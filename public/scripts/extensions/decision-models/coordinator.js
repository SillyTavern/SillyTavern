import { ANSWER_STATUS, DecisionError, FATAL_ERRORS, createErrorAnswer, finalizeAnswer } from './contract.js';
import { estimateTokens } from './protocols.js';

/**
 * Turns one set of questions into as few requests as the connection allows, and runs them within a deadline.
 * It knows neither profiles nor providers: an adapter sends the requests.
 *
 * @typedef {import('./contract.js').NormalizedQuestion} NormalizedQuestion
 * @typedef {import('./contract.js').DecisionAnswer} DecisionAnswer
 * @typedef {import('./contract.js').DecisionErrorInfo} DecisionErrorInfo
 */

/**
 * @typedef {object} DecisionAdapter Sends questions about one state to one connection
 * @property {string} key Identity of the connection and everything that changes its answers. Requests with the same key share the limit for requests at the same time.
 * @property {import('./protocols.js').DecisionCapabilities} capabilities What the connection can do
 * @property {(state: string|object, questions: NormalizedQuestion[], signal: AbortSignal) => Promise<import('./protocols.js').ProtocolResponse>} send Sends one request
 */

/**
 * @typedef {object} DecisionRunStats
 * @property {number} requests Requests sent, with retries
 * @property {number} retries Requests repeated after a rate limit or an overload
 * @property {number} reused Answers taken over from an earlier request with the same scope
 * @property {number} queueTime Longest time a request waited for a free place, in milliseconds
 * @property {number|null} inputTokens Reported usage, or null if nothing was reported
 * @property {number|null} outputTokens Reported usage, or null if nothing was reported
 * @property {string|null} model Model reported by the connection
 */

const MAX_RETRIES = 3;
const RETRY_DELAY = 500;
const RETRYABLE = ['rate_limited', 'overloaded'];
/** Overhead of one question in the request format, in tokens */
const QUESTION_OVERHEAD = 12;

/**
 * Waits, and stops waiting when the signal is aborted.
 * @param {number} ms Time in milliseconds
 * @param {AbortSignal} signal Signal
 * @returns {Promise<void>}
 */
function wait(ms, signal) {
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

/**
 * @template T
 * @param {Promise<T>} promise Work
 * @param {AbortSignal} signal Signal to stop waiting for it
 * @returns {Promise<T>} Its result. Rejects as soon as the signal aborts, even if the work goes on.
 */
async function untilAborted(promise, signal) {
    let onAbort;
    const aborted = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        const result = await Promise.race([promise, aborted]);
        signal.throwIfAborted();
        return result;
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}

/** Limits how many requests one connection gets at the same time. */
class RequestSlots {
    /** @type {Map<string, {active: number, waiting: (() => void)[]}>} */
    #queues = new Map();

    /**
     * @param {string} key Identity of the connection
     * @param {number} limit Requests at the same time
     * @param {AbortSignal} signal Signal to stop waiting
     * @returns {Promise<() => void>} Function that frees the place again
     */
    async acquire(key, limit, signal) {
        signal.throwIfAborted();
        if (!this.#queues.has(key)) this.#queues.set(key, { active: 0, waiting: [] });
        const queue = this.#queues.get(key);
        if (queue.active >= Math.max(1, limit)) {
            await new Promise((resolve, reject) => {
                const onAbort = () => {
                    queue.waiting = queue.waiting.filter(x => x !== onFree);
                    reject(signal.reason);
                };
                const onFree = () => {
                    signal.removeEventListener('abort', onAbort);
                    resolve();
                };
                queue.waiting.push(onFree);
                signal.addEventListener('abort', onAbort, { once: true });
            });
        } else {
            queue.active++;
        }
        return () => {
            // The place goes directly to the next one, so that nobody can slip in between.
            const next = queue.waiting.shift();
            if (next) return next();
            if (--queue.active === 0) this.#queues.delete(key);
        };
    }
}

/**
 * Estimated size of a question, the same for every protocol.
 * @param {NormalizedQuestion} question Question
 * @returns {number} Tokens
 */
function estimateQuestion(question) {
    const { instruction, options, levels, criteria } = question;
    return QUESTION_OVERHEAD + estimateTokens(JSON.stringify([instruction, options.map(x => [x.name, x.description]), levels, criteria]));
}

/**
 * Sorts questions into requests that stay below the limits of the connection.
 * @param {NormalizedQuestion[]} questions Questions about the same state
 * @param {number} stateTokens Size of the state
 * @param {import('./protocols.js').DecisionRequestLimits} limits Limits of the connection
 * @returns {{batches: NormalizedQuestion[][], oversized: NormalizedQuestion[]}} Requests, and questions that fit into none
 */
export function packQuestions(questions, stateTokens, limits) {
    const requestLimit = limits.requestTokens ?? Infinity;
    const singleLimit = Math.min(limits.questionTokens ?? Infinity, requestLimit);
    const countLimit = limits.questions ?? Infinity;
    /** @type {NormalizedQuestion[][]} */
    const batches = [];
    const oversized = [];
    let size = Infinity;
    for (const question of questions) {
        const tokens = estimateQuestion(question);
        if (stateTokens + tokens > singleLimit) {
            oversized.push(question);
            continue;
        }
        const current = batches[batches.length - 1];
        if (!current || size + tokens > requestLimit || current.length >= countLimit) {
            batches.push([question]);
            size = stateTokens + tokens;
        } else {
            current.push(question);
            size += tokens;
        }
    }
    return { batches, oversized };
}

export class DecisionCoordinator {
    #slots = new RequestSlots();
    /**
     * Answers that can be used again. They live as long as the scope object, so they cannot leak into another chat or a later turn.
     * @type {WeakMap<object, Map<string, DecisionAnswer>>}
     */
    #scopes = new WeakMap();

    /**
     * @param {object} run What to do
     * @param {DecisionAdapter} run.adapter Connection
     * @param {string|object} run.state Checked state
     * @param {NormalizedQuestion[]} run.questions Checked questions
     * @param {number} run.timeout Time for everything, in milliseconds
     * @param {AbortSignal} [run.signal] Signal of the caller
     * @param {object} [run.scope] Answers are used again for the same question and state within this object
     * @returns {Promise<{answers: Map<string, DecisionAnswer>, stats: DecisionRunStats, error: DecisionErrorInfo|null}>} Answers by question id
     */
    async run({ adapter, state, questions, timeout, signal, scope }) {
        const { capabilities } = adapter;
        /** @type {Map<string, DecisionAnswer>} */
        const answers = new Map();
        /** @type {DecisionRunStats} */
        const stats = { requests: 0, retries: 0, reused: 0, queueTime: 0, inputTokens: null, outputTokens: null, model: null };
        /** @type {DecisionError|null} */
        let firstError = null;

        const stateText = typeof state === 'string' ? state : JSON.stringify(state);
        const cache = scope ? this.#getCache(scope) : null;
        const getCacheKey = question => JSON.stringify([adapter.key, stateText, { ...question, id: '' }]);

        const open = questions.filter(question => {
            if (!capabilities.types.includes(question.type)) {
                answers.set(question.id, { type: question.type, status: ANSWER_STATUS.UNSUPPORTED, error: { code: 'unsupported_profile', message: 'This connection cannot answer this kind of question.' } });
                return false;
            }
            const known = cache?.get(getCacheKey(question));
            if (known) {
                answers.set(question.id, known);
                stats.reused++;
            }
            return !known;
        });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new DecisionError('timeout', 'The decision took too long.')), timeout);
        const onAbort = () => controller.abort(new DecisionError('cancelled', 'The decision was cancelled.'));
        if (signal?.aborted) onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });

        /** @param {NormalizedQuestion[]} batch @param {DecisionError} error */
        const fail = (batch, error) => {
            firstError ??= error;
            for (const question of batch) answers.set(question.id, createErrorAnswer(question.type, error.toInfo()));
        };

        /** @param {any} error @returns {DecisionError} */
        const toDecisionError = error => {
            if (controller.signal.aborted && controller.signal.reason instanceof DecisionError) return controller.signal.reason;
            if (error instanceof DecisionError) return error;
            console.warn('Decision request failed', error);
            return new DecisionError('provider', 'The decision request failed. The browser console has the details.', { cause: error });
        };

        /** @type {DecisionError|null} */
        let fatal = null;

        /** @param {NormalizedQuestion[]} batch @returns {Promise<void>} */
        const runBatch = async batch => {
            for (let attempt = 0; ; attempt++) {
                if (fatal) return fail(batch, fatal);
                let release = null;
                try {
                    const queuedAt = performance.now();
                    release = await this.#slots.acquire(adapter.key, capabilities.limits.concurrent, controller.signal);
                    stats.queueTime = Math.max(stats.queueTime, performance.now() - queuedAt);
                    if (fatal) return fail(batch, fatal);
                    stats.requests++;
                    // Not every step of a connection listens to the signal, such as a question to the user. The time is up anyway.
                    const response = await untilAborted(adapter.send(state, batch, controller.signal), controller.signal);
                    stats.model = response.model ?? stats.model;
                    for (const field of /** @type {const} */ (['inputTokens', 'outputTokens'])) {
                        const value = response.usage?.[field];
                        if (value !== undefined) stats[field] = (stats[field] ?? 0) + value;
                    }
                    batch.forEach((question, index) => {
                        const answer = finalizeAnswer(question, response.answers[index]);
                        answers.set(question.id, answer);
                        if (answer.status === ANSWER_STATUS.OK) cache?.set(getCacheKey(question), answer);
                    });
                    return;
                } catch (caught) {
                    const error = toDecisionError(caught);
                    release?.();
                    release = null;
                    if (error.code === 'too_large' && batch.length > 1) {
                        const middle = Math.ceil(batch.length / 2);
                        await Promise.all([runBatch(batch.slice(0, middle)), runBatch(batch.slice(middle))]);
                        return;
                    }
                    if (!RETRYABLE.includes(error.code) || attempt >= MAX_RETRIES) {
                        if (FATAL_ERRORS.includes(error.code)) fatal ??= error;
                        return fail(batch, error);
                    }
                    stats.retries++;
                    try {
                        await wait(error.retryAfter ?? RETRY_DELAY * 2 ** attempt, controller.signal);
                    } catch {
                        // The time is up while waiting. The rate limit is the reason that helps, not the timeout.
                        return fail(batch, signal?.aborted ? toDecisionError(null) : error);
                    }
                } finally {
                    release?.();
                }
            }
        };

        try {
            const { batches, oversized } = packQuestions(open, estimateTokens(stateText), capabilities.limits);
            if (oversized.length) {
                fail(oversized, new DecisionError('too_large', 'The state and this question are too large for the connection.'));
            }
            await Promise.all(batches.map(runBatch));
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        }

        return { answers, stats, error: firstError?.toInfo() ?? null };
    }

    /**
     * @param {object} scope Scope object
     * @returns {Map<string, DecisionAnswer>} Answers of this scope
     */
    #getCache(scope) {
        if (!this.#scopes.has(scope)) this.#scopes.set(scope, new Map());
        return this.#scopes.get(scope);
    }
}
