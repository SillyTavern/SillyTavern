import { extractJsonFromData, extractMessageFromData } from '../../../script.js';
import { getProfileKind, normalizeProfile, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { getProfileById, getProfiles } from '../../connection-profiles/store.js';
import { ConnectionManagerRequestService } from '../shared.js';
import { t } from '../../i18n.js';
import { getProviderKeyName, sendProviderRequest } from '../../provider-requests.js';
import { isHostSecretKey, secret_state } from '../../secrets.js';
import { textgen_types } from '../../textgen-settings.js';
import { uuidv4 } from '../../utils.js';
import { isLocalProfile, sendLocalRequest } from './local.js';
import { createErrorAnswer, DecisionError, getResultStatus, normalizeQuestions, normalizeState } from './contract.js';
import { DecisionCoordinator } from './coordinator.js';
import { buildDecisionMessages, buildDecisionSchema, createHttpError, getCompletionCapabilities, parseDecisionCompletion, SERVER_PROTOCOLS } from './protocols.js';
import { getDecisionSettings, isDecisionModelsEnabled } from './settings.js';

/**
 * Asks structured questions about a given state, through a saved connection and apart from the conversation.
 * The active connection, its preset and its key are never read or changed, unless the caller picks a profile that uses the same ones.
 *
 * The result is data. This service runs no commands and has no effects. What an answer leads to is decided by the code that asked.
 *
 * @typedef {import('./contract.js').DecisionQuestion} DecisionQuestion
 * @typedef {import('./contract.js').DecisionAnswer} DecisionAnswer
 * @typedef {import('./protocols.js').DecisionCapabilities} DecisionCapabilities
 */

/**
 * @typedef {object} DecisionRequest
 * @property {string|object} state What to judge: a text, or plain data. Send only what the questions need.
 * @property {Record<string, DecisionQuestion>} questions Questions by an id of your choice
 * @property {string} [profileId] Connection to ask. Default: the default decision profile of the user.
 * @property {AbortSignal} [signal] Signal to cancel
 * @property {number} [timeout] Time for everything, in milliseconds
 * @property {object} [scope] Any object of yours. Within it, the same question about the same state is asked once. Use one object per turn, and drop it afterwards.
 * @property {string} [consumer] Name for the diagnostics, such as the name of your extension
 */

/**
 * @typedef {object} DecisionResult
 * @property {import('./contract.js').DecisionResultStatus} status 'complete' if every question was answered
 * @property {Record<string, DecisionAnswer>} answers Answer for each question. Check its `status` first: no answer is not a "no".
 * @property {{id: string, name: string, kind: string}|null} profile Connection that was asked
 * @property {string|null} model Model that answered, as reported, or as set in the profile
 * @property {number} elapsed Time for everything, in milliseconds
 * @property {number} requests Requests sent
 * @property {number} reused Answers taken over from an earlier request with the same scope
 * @property {{inputTokens: number|null, outputTokens: number|null}} usage Reported by the connection, or null
 * @property {import('./contract.js').DecisionErrorInfo} [error] First problem, if there was one
 */

/**
 * @typedef {Omit<DecisionResult, 'answers'> & {id: string, time: number, consumer: string, questions: number, unresolved: number, retries: number, queueTime: number}} DecisionDiagnostics One request, without its content
 */

const MAX_DIAGNOSTICS = 100;
const MAX_TIMEOUT = 5 * 60 * 1000;
const ERROR_TEXT_LIMIT = 2000;
/** Room for the reasoning some models write first, and for each answer */
const COMPLETION_TOKENS = Object.freeze({ base: 1024, perQuestion: 32 });

const coordinator = new DecisionCoordinator();
/** @type {DecisionDiagnostics[]} */
const diagnostics = [];

/**
 * Only the server knows the keys. This tells what is missing before anything is sent.
 * @param {string} url Address of the decision server
 * @param {string} [secretId] Saved key the profile asks for
 * @returns {boolean} Whether the server may be asked without a key, such as one on this computer
 * @throws {DecisionError} If a key is needed and not saved
 */
function checkKey(url, secretId) {
    const name = getProviderKeyName(url);
    const saved = secret_state[name];
    if (secretId && !(Array.isArray(saved) && saved.some(x => x.id === secretId))) {
        throw new DecisionError('auth', t`The API key of the decision profile is not saved anymore.`);
    }
    if (!isHostSecretKey(name) && !saved) {
        throw new DecisionError('auth', t`No API key is saved for ${new URL(url).host}.`);
    }
    return isHostSecretKey(name) && !secretId;
}

/**
 * @param {any} profile Copy of a decision profile
 * @param {import('./protocols.js').ServerProtocol} protocol Protocol of the profile
 * @returns {import('./coordinator.js').DecisionAdapter} Adapter
 */
function createServerAdapter(profile, protocol) {
    const { id, url, model, limits, 'secret-id': secretId } = profile;
    return {
        key: JSON.stringify([id, profile.protocol, url, model, secretId]),
        capabilities: protocol.getCapabilities(limits),
        send: async (state, questions, signal) => {
            const body = protocol.buildRequest(model, state, questions);
            if (Array.isArray(body.questions) && body.questions.length === 0) {
                return protocol.parseResponse({ answers: [] }, questions);
            }
            const optional = checkKey(url, secretId);
            let response;
            try {
                response = await sendProviderRequest({ url, body, auth: { mode: 'bearer', optional }, secretId, signal });
            } catch (error) {
                if (signal.aborted) throw error;
                throw new DecisionError('network', t`The decision server could not be reached.`, { cause: error });
            }
            if (!response.ok) {
                const body = (await response.text().catch(() => '')).slice(0, ERROR_TEXT_LIMIT);
                throw createHttpError(response.status, body, response.headers.get('Retry-After'));
            }
            let data;
            try {
                data = await response.json();
            } catch (error) {
                if (signal.aborted) throw error;
                throw new DecisionError('invalid_response', t`The decision server did not reply with JSON.`);
            }
            return protocol.parseResponse(data, questions);
        },
    };
}

/**
 * @param {string} type Text Completion backend
 * @returns {boolean} Whether it can make the answer follow a JSON schema
 */
function supportsSchema(type) {
    return [textgen_types.TABBY, textgen_types.LLAMACPP, textgen_types.VLLM, textgen_types.APHRODITE].includes(type);
}

/**
 * @param {any} usage Usage object of a completion
 * @returns {{inputTokens?: number, outputTokens?: number}} Usage in one form
 */
function readCompletionUsage(usage) {
    const pick = (...names) => names.map(name => usage?.[name]).find(Number.isInteger);
    return { inputTokens: pick('prompt_tokens', 'input_tokens'), outputTokens: pick('completion_tokens', 'output_tokens') };
}

/**
 * @param {any} profile Copy of a decision profile for the local model
 * @param {import('./protocols.js').ServerProtocol} protocol Protocol of the profile
 * @returns {import('./coordinator.js').DecisionAdapter} Adapter
 */
function createLocalAdapter({ id, model, limits }, protocol) {
    return {
        key: JSON.stringify([id, 'local', model]),
        capabilities: protocol.getCapabilities(limits),
        send: async (state, questions, signal) => {
            const response = await sendLocalRequest('ask', protocol.buildRequest(model, state, questions), signal);
            const text = await response.text();
            if (response.ok) return protocol.parseResponse(JSON.parse(text), questions);
            if (response.status === 409) throw new DecisionError('unsupported_profile', t`The local model is not downloaded.`);
            if (response.status === 500) throw new DecisionError('network', t`The local model failed. Check the server console for details.`);
            throw createHttpError(response.status, text.slice(0, ERROR_TEXT_LIMIT));
        },
    };
}

/**
 * @param {any} profile Copy of a completion profile
 * @returns {import('./coordinator.js').DecisionAdapter} Adapter
 */
function createCompletionAdapter(profile) {
    const api = ConnectionManagerRequestService.validateProfile(profile);
    const isChat = api.selected === 'openai';
    const enforced = isChat || supportsSchema(api.type);
    return {
        key: JSON.stringify(profile),
        capabilities: getCompletionCapabilities(enforced ? 'schema' : 'prompt'),
        send: async (state, questions, signal) => {
            const schema = buildDecisionSchema(questions);
            // Chat Completion takes the schema with its name, Text Completion backends take the bare schema under the name they know.
            const override = isChat ? { json_schema: schema } : enforced ? { json_schema: schema.value, guided_json: schema.value } : {};
            const maxTokens = COMPLETION_TOKENS.base + COMPLETION_TOKENS.perQuestion * questions.length;
            /** @type {any} */
            let data;
            try {
                data = await ConnectionManagerRequestService.sendProfileRequest(profile, buildDecisionMessages(state, questions), maxTokens, { stream: false, signal, extractData: false }, override);
            } catch (error) {
                if (signal.aborted) throw error;
                // The server does not pass on the status of the provider here, so there is nothing to tell a rate limit by.
                console.warn('Decision request failed', error);
                throw new DecisionError('provider', t`The connection "${profile.name}" could not answer.`, { cause: error });
            }
            const content = isChat
                ? extractJsonFromData(data, { mainApi: api.selected, chatCompletionSource: api.source, returnInvalidJson: true })
                : extractMessageFromData(data, api.selected);
            return { ...parseDecisionCompletion(content, questions), model: profile.model, usage: readCompletionUsage(data?.usage) };
        },
    };
}

/**
 * Finds the connection and takes a copy of it, so that later changes do not reach a running request.
 * @param {string} [profileId] Profile id. Default: the default decision profile.
 * @returns {{profile: any, adapter: import('./coordinator.js').DecisionAdapter}} Connection
 * @throws {DecisionError} If there is no usable connection
 */
function resolveConnection(profileId) {
    if (!isDecisionModelsEnabled()) {
        throw new DecisionError('disabled', t`The extension "Decision Models" is switched off.`);
    }
    const id = profileId || getDecisionSettings().profileId;
    if (!id) {
        throw new DecisionError('no_profile', t`No decision profile is selected.`);
    }
    const saved = getProfileById(id);
    if (!saved) {
        throw new DecisionError('profile_not_found', t`The decision profile does not exist anymore.`);
    }
    const profile = normalizeProfile(saved);
    switch (getProfileKind(profile)) {
        case PROFILE_KINDS.DECISION:
            if (!Object.hasOwn(SERVER_PROTOCOLS, profile.protocol)) {
                throw new DecisionError('unsupported_profile', t`The protocol of the profile "${profile.name}" is not known.`);
            }
            return { profile, adapter: (isLocalProfile(profile) ? createLocalAdapter : createServerAdapter)(profile, SERVER_PROTOCOLS[profile.protocol]) };
        case PROFILE_KINDS.COMPLETION:
            if (!ConnectionManagerRequestService.isProfileSupported(profile)) {
                throw new DecisionError('unsupported_profile', t`The connection "${profile.name}" cannot be used in the background.`);
            }
            return { profile, adapter: createCompletionAdapter(profile) };
        default:
            throw new DecisionError('unsupported_profile', t`The profile "${profile.name}" cannot answer decisions.`);
    }
}

/**
 * Asks a connection to answer structured questions about a state.
 *
 * Problems of the connection do not throw. They are in the result, for the request and for each question, because some questions may still have an answer.
 * @param {DecisionRequest} request What to ask
 * @returns {Promise<DecisionResult>} Checked answers
 * @throws {DecisionError} With the code `invalid_request`, if the state or a question is not valid
 */
export async function evaluateDecisions({ state, questions, profileId, signal, timeout, scope, consumer = '' }) {
    const checkedState = normalizeState(state);
    const checkedQuestions = normalizeQuestions(questions);
    const limit = Math.min(Number(timeout) > 0 ? Number(timeout) : getDecisionSettings().timeout, MAX_TIMEOUT);
    const startedAt = performance.now();

    let connection = null;
    let run;
    try {
        connection = resolveConnection(profileId);
        run = await coordinator.run({ adapter: connection.adapter, state: checkedState, questions: checkedQuestions, timeout: limit, signal, scope });
    } catch (error) {
        if (!(error instanceof DecisionError)) throw error;
        const info = error.toInfo();
        run = {
            answers: new Map(checkedQuestions.map(x => [x.id, createErrorAnswer(x.type, info)])),
            stats: { requests: 0, retries: 0, reused: 0, queueTime: 0, inputTokens: null, outputTokens: null, model: null },
            error: info,
        };
    }

    const { answers, stats, error } = run;
    const profile = connection?.profile;
    /** @type {DecisionResult} */
    const result = {
        status: getResultStatus([...answers.values()]),
        answers: Object.fromEntries(checkedQuestions.map(x => [x.id, answers.get(x.id)])),
        profile: profile ? { id: profile.id, name: profile.name, kind: getProfileKind(profile) } : null,
        model: stats.model ?? profile?.model ?? null,
        elapsed: Math.round(performance.now() - startedAt),
        requests: stats.requests,
        reused: stats.reused,
        usage: { inputTokens: stats.inputTokens, outputTokens: stats.outputTokens },
        ...(error ? { error } : {}),
    };

    const summary = { ...result };
    delete summary.answers;
    diagnostics.push({
        ...summary,
        id: uuidv4(),
        time: Date.now(),
        consumer: String(consumer),
        questions: checkedQuestions.length,
        unresolved: [...answers.values()].filter(x => x.status !== 'ok').length,
        retries: stats.retries,
        queueTime: Math.round(stats.queueTime),
    });
    if (diagnostics.length > MAX_DIAGNOSTICS) diagnostics.shift();

    return result;
}

/**
 * Tells what a connection can do, without asking it.
 * @param {string} [profileId] Profile id. Default: the default decision profile.
 * @returns {DecisionCapabilities & {supported: boolean, error?: import('./contract.js').DecisionErrorInfo}} Capabilities. If `supported` is false, the error says why.
 */
export function getDecisionCapabilities(profileId) {
    try {
        return { supported: true, ...resolveConnection(profileId).adapter.capabilities };
    } catch (error) {
        if (!(error instanceof DecisionError)) throw error;
        return { supported: false, error: error.toInfo(), protocol: '', types: [], probabilities: false, independentQuestions: false, unknown: false, output: 'prompt', limits: { requestTokens: null, questionTokens: null, questions: null, concurrent: 0 } };
    }
}

/**
 * Lists the last requests of this session: which connection, how many questions, time and reported usage. Never what was asked or answered.
 * @returns {DecisionDiagnostics[]} Oldest first
 */
export function getDecisionDiagnostics() {
    return structuredClone(diagnostics);
}

/**
 * Lists the saved profiles that can answer decisions.
 * @returns {{id: string, name: string, kind: string}[]} Profiles, decision connections first. None while the extension is switched off.
 */
export function listDecisionProfiles() {
    if (!isDecisionModelsEnabled()) return [];
    return getProfiles()
        .filter(x => getProfileKind(x) === PROFILE_KINDS.DECISION || (getProfileKind(x) === PROFILE_KINDS.COMPLETION && ConnectionManagerRequestService.isProfileSupported(x)))
        .map(x => ({ id: x.id, name: x.name, kind: getProfileKind(x) }))
        .sort((a, b) => b.kind.localeCompare(a.kind) || a.name.localeCompare(b.name));
}
