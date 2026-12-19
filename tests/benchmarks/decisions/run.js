import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ConditionChecks, DECISION_MODES } from '../../../public/scripts/extensions/decision-models/conditions.js';
import { DecisionError, getResultStatus, normalizeQuestions } from '../../../public/scripts/extensions/decision-models/contract.js';
import { DecisionCoordinator } from '../../../public/scripts/extensions/decision-models/coordinator.js';
import { buildDecisionMessages, buildDecisionSchema, createHttpError, estimateTokens, getCompletionCapabilities, parseDecisionCompletion, SERVER_PROTOCOLS } from '../../../public/scripts/extensions/decision-models/protocols.js';
import { compareThresholds, getReliability, scoreAnswers, summarizeTimes } from './metrics.js';
import { startMockServer } from './mock-server.js';

const HELP = `Measures how World Info conditions are checked. Uses the same code as SillyTavern for batching and checking.

  node run.js scale      Requests, tokens and time for many conditions. Default: a local mock server, free.
  node run.js accuracy   Compares answers with the labels in scenes.json. Needs a real model.

Options
  --live                 Ask a real connection. Costs money with a paid provider.
  --url, --model         Address and model of the connection. Use a fixed model version, not an alias.
  --protocol             systemone (default), openai (its Decisions API) or completion (chat completions with a JSON schema)
  --body                 completion: fields to add to every request, as JSON. null removes a field.
                         OpenAI: {"max_tokens":null,"max_completion_tokens":2048,"reasoning_effort":"none"}
  --price                USD for 1 million input tokens, to estimate the cost. Default: 0.042
  --max-cost             Most USD to spend. Required with --live. Nothing is sent if the estimate is above it.
  --yes                  Send the live requests. Without it, only the estimate is shown.
  --runs                 Repetitions. Default: 20 for scale, 3 for accuracy.
  --conditions           scale: numbers of conditions, with commas. Default: 25,100,1000,5000
  --states               scale: numbers of different states. Default: 1,10
  --context              scale: tokens of chat text in each state. Default: 1500
  --threshold            Likelihood from which a condition is met. Default: 0.5
  --out                  File for the full result as JSON

The key is read from the environment variable DECISION_API_KEY. It is never written anywhere.`;

const { values: options, positionals: [command] } = parseArgs({
    allowPositionals: true,
    options: {
        live: { type: 'boolean', default: false },
        yes: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
        url: { type: 'string' },
        model: { type: 'string' },
        protocol: { type: 'string', default: 'systemone' },
        body: { type: 'string', default: '{}' },
        price: { type: 'string', default: '0.042' },
        'max-cost': { type: 'string' },
        runs: { type: 'string' },
        conditions: { type: 'string', default: '25,100,1000,5000' },
        states: { type: 'string', default: '1,10' },
        context: { type: 'string', default: '1500' },
        threshold: { type: 'string', default: '0.5' },
        out: { type: 'string' },
    },
});

const toCost = tokens => tokens * Number(options.price) / 1e6;
const toNumbers = text => text.split(',').map(Number);

/** Estimated size of what was sent. Requests stop before it passes the limit. */
const spend = { requests: 0, tokens: 0, limit: options.live ? Number(options['max-cost']) : Infinity };

/**
 * Calls the connection directly, without the SillyTavern server.
 * @param {string} url Address
 * @param {string} model Model
 * @returns {import('../../../public/scripts/extensions/decision-models/coordinator.js').DecisionAdapter} Connection
 */
function createAdapter(url, model) {
    const native = SERVER_PROTOCOLS[options.protocol];
    const key = options.live ? process.env.DECISION_API_KEY : undefined;
    const extra = JSON.parse(options.body);
    const buildBody = (state, questions) => {
        if (native) return native.buildRequest(model, state, questions);
        const { name, strict, value } = buildDecisionSchema(questions);
        const body = { model, messages: buildDecisionMessages(state, questions), max_tokens: 1024 + 32 * questions.length, response_format: { type: 'json_schema', json_schema: { name, strict, schema: value } }, ...extra };
        return Object.fromEntries(Object.entries(body).filter(([, x]) => x !== null));
    };
    return {
        key: url,
        capabilities: native ? native.getCapabilities() : getCompletionCapabilities('schema'),
        send: async (state, questions, signal) => {
            const body = JSON.stringify(buildBody(state, questions));
            const tokens = estimateTokens(body);
            if (toCost(spend.tokens + tokens) > spend.limit) {
                throw new DecisionError('provider', 'Stopped: the next request could pass --max-cost.');
            }
            spend.requests++;
            spend.tokens += tokens;
            const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body, signal });
            if (!response.ok) {
                throw createHttpError(response.status, (await response.text()).slice(0, 2000), response.headers.get('Retry-After'));
            }
            const data = await response.json();
            if (native) return native.parseResponse(data, questions);
            return { ...parseDecisionCompletion(data.choices?.[0]?.message?.content, questions), model: data.model, usage: { inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens } };
        },
    };
}

/**
 * @param {import('../../../public/scripts/extensions/decision-models/coordinator.js').DecisionAdapter} adapter Connection
 * @returns {ConditionChecks} Checks like the ones of a World Info scan, without its limit for requests
 */
function createChecks(adapter) {
    const coordinator = new DecisionCoordinator();
    return new ConditionChecks({
        timeout: 60000,
        maxRequests: 0,
        threshold: adapter.capabilities.probabilities ? Number(options.threshold) : undefined,
        evaluate: async (state, questions, timeout) => {
            const startedAt = performance.now();
            const { answers, stats, error } = await coordinator.run({ adapter, state, questions: normalizeQuestions(questions), timeout });
            return {
                status: getResultStatus([...answers.values()]),
                answers: Object.fromEntries(answers),
                profile: null,
                model: stats.model,
                elapsed: performance.now() - startedAt,
                requests: stats.requests,
                reused: stats.reused,
                usage: { inputTokens: stats.inputTokens, outputTokens: stats.outputTokens },
                ...(error ? { error } : {}),
            };
        },
    });
}

const createEntry = (uid, decisionCondition) => ({ world: 'Benchmark', uid, decisionMode: DECISION_MODES.DECISION, decisionCondition });

/**
 * @param {number} tokens Estimated input tokens of everything
 * @returns {boolean} Whether to go on
 */
function confirmSpend(tokens) {
    if (!options.live) return true;
    const cost = toCost(tokens);
    console.log(`Estimate: ${Math.round(tokens)} input tokens, ${cost.toFixed(4)} USD at ${options.price} USD for 1 million. Limit: ${spend.limit} USD. Generated tokens and retries are not included.`);
    if (cost > spend.limit) {
        console.log('Not started. Set --max-cost above the estimate, or measure less.');
        return false;
    }
    if (!options.yes) console.log('Not started. Add --yes to send the requests.');
    return options.yes;
}

/**
 * @param {number} count Number of conditions
 * @param {number} states Number of different states
 * @returns {{entries: any[], getState: (entry: any) => object}} Made-up entries with conditions of ordinary length
 */
function createScale(count, states) {
    const sentence = 'The road to the old mill was longer than anyone remembered, and nobody spoke. ';
    const text = sentence.repeat(Math.ceil(Number(options.context) * 4 / sentence.length));
    const list = Array.from({ length: states }, (_, index) => ({ messages: [`Scene ${index}`, text] }));
    const entries = Array.from({ length: count }, (_, uid) => createEntry(uid, `The party has entered place #${uid}, and is not only talking about it.`));
    return { entries, getState: entry => list[entry.uid % states] };
}

/**
 * @param {import('../../../public/scripts/extensions/decision-models/coordinator.js').DecisionAdapter} adapter Connection
 * @returns {Promise<object[]|null>} One row for each size
 */
async function runScale(adapter) {
    const runs = Number(options.runs ?? 20);
    const grid = toNumbers(options.conditions).flatMap(count => toNumbers(options.states).filter(x => x <= count).map(states => ({ count, states })));
    const estimate = grid.reduce((sum, { count, states }) => {
        const { entries, getState } = createScale(count, states);
        return sum + states * estimateTokens(JSON.stringify(getState(entries[0]))) + entries.reduce((a, x) => a + estimateTokens(x.decisionCondition) + 30, 0);
    }, 0) * runs;
    if (!confirmSpend(estimate)) return null;

    const rows = [];
    for (const { count, states } of grid) {
        const { entries, getState } = createScale(count, states);
        const times = [];
        let report = null;
        let failedRuns = 0;
        for (let run = 0; run < runs; run++) {
            const checks = createChecks(adapter);
            const startedAt = performance.now();
            await checks.run(entries, getState);
            times.push(performance.now() - startedAt);
            report = checks.getReport(entries, () => false);
            if (report.unresolved) failedRuns++;
        }
        const { inputTokens } = report.usage;
        rows.push({ conditions: count, states, requests: report.requests, inputTokens, usdPer1000Replies: inputTokens === null ? null : Number((toCost(inputTokens) * 1000).toFixed(3)), unresolved: report.unresolved, failedRuns, ...summarizeTimes(times) });
    }
    console.table(rows);
    return rows;
}

/**
 * @param {import('../../../public/scripts/extensions/decision-models/coordinator.js').DecisionAdapter} adapter Connection
 * @returns {Promise<object|null>} Scores for each way to ask
 */
async function runAccuracy(adapter) {
    /** @type {{id: string, messages: string[], conditions: {text: string, expected: boolean|null, kind: string}[]}[]} */
    const scenes = JSON.parse(await readFile(new URL('./scenes.json', import.meta.url), 'utf8'));
    const runs = Number(options.runs ?? 3);
    // All conditions of a scene at once, in both orders, and each one by itself: shows whether questions influence each other.
    const variants = { together: list => [list], reversed: list => [list.slice().reverse()], single: list => list.map(x => [x]) };
    const groups = Object.values(variants).flatMap(split => scenes.flatMap(scene => split(scene.conditions).map(group => ({ scene, group }))));
    const estimate = groups.reduce((sum, { scene, group }) => sum + estimateTokens(JSON.stringify([scene.messages, group])) + 200, 0) * runs;
    if (!confirmSpend(estimate)) return null;

    const result = {};
    for (const [name, split] of Object.entries(variants)) {
        const judgements = [];
        const times = [];
        for (let run = 0; run < runs; run++) {
            for (const scene of scenes) {
                for (const group of split(scene.conditions)) {
                    const entries = group.map((x, uid) => createEntry(uid, x.text));
                    const checks = createChecks(adapter);
                    const startedAt = performance.now();
                    await checks.run(entries, () => ({ messages: scene.messages }));
                    times.push(performance.now() - startedAt);
                    for (const { uid, outcome, probability, error } of checks.getReport(entries, () => false).entries) {
                        judgements.push({ scene: scene.id, run, ...group[uid], probability, actual: outcome === 'unresolved' ? null : outcome === 'met', error: error?.code });
                    }
                }
            }
        }
        const answers = Map.groupBy(judgements, x => JSON.stringify([x.scene, x.text]));
        result[name] = {
            ...scoreAnswers(judgements),
            changedBetweenRuns: [...answers.values()].filter(list => new Set(list.map(x => x.actual)).size > 1).length,
            times: summarizeTimes(times),
            byKind: Object.fromEntries([...Map.groupBy(judgements, x => x.kind)].map(([kind, list]) => [kind, scoreAnswers(list)])),
            thresholds: compareThresholds(judgements, [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]),
            reliability: getReliability(judgements),
            mistakes: judgements.filter(x => x.expected !== null && x.actual !== x.expected),
        };
    }
    console.table(Object.fromEntries(Object.entries(result).map(([name, { precision, recall, f1, falsePositive, falseNegative, unresolved, changedBetweenRuns, times }]) => [name, { precision, recall, f1, falseActivations: falsePositive, missed: falseNegative, unresolved, changedBetweenRuns, p50: times.p50 }])));
    return result;
}

async function main() {
    if (options.help || !['scale', 'accuracy'].includes(command)) return console.log(HELP);
    if (!['systemone', 'openai', 'completion'].includes(options.protocol)) throw new Error('--protocol is systemone, openai or completion.');
    if (options.live && !(options.url && options.model && Number(options['max-cost']) > 0)) throw new Error('--live needs --url, --model and --max-cost.');
    if (!options.live && command === 'accuracy') throw new Error('accuracy needs a real model, see --live. The mock server does not understand text.');
    if (!options.live && options.protocol !== 'systemone') throw new Error('The mock server only speaks systemone.');

    const mock = options.live ? null : await startMockServer();
    try {
        const adapter = createAdapter(mock?.url ?? options.url, options.model ?? 'mock');
        console.log(mock ? 'MOCK SERVER: batching, requests and token counts are real. The answers and the time of the model are made up.' : 'LIVE');
        const result = await (command === 'scale' ? runScale(adapter) : runAccuracy(adapter));
        if (result && options.out) {
            const { runs, conditions, states, context, threshold, price, protocol, model, body } = options;
            await writeFile(options.out, JSON.stringify({
                command,
                isMock: Boolean(mock),
                time: new Date().toISOString(),
                node: process.version,
                platform: process.platform,
                host: mock ? 'mock' : new URL(options.url).host,
                settings: { runs, conditions, states, context, threshold, price, protocol, model, body },
                spend: mock ? null : { requests: spend.requests, estimatedInputTokens: spend.tokens, estimatedUsd: toCost(spend.tokens) },
                result,
            }, null, 2));
            console.log(`Saved: ${options.out}`);
        }
    } finally {
        await mock?.close();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
