import { DECISION_LIMITS, FATAL_ERRORS } from './contract.js';

/**
 * Conditions of World Info entries: when an entry has one, and what the answers were during one scan.
 * This module knows neither World Info nor the page. It gets a function that asks, so it can be tested and measured by itself.
 */

/** How the condition and the keywords of an entry work together */
export const DECISION_MODES = Object.freeze({
    /** Keywords only, as without this feature */
    OFF: 'off',
    /** Only the condition counts */
    DECISION: 'decision',
    /** A keyword has to match first, then the condition has to be met */
    KEYWORD_AND_DECISION: 'keywordAndDecision',
    /** A matching keyword is enough. Without one, the condition is checked */
    KEYWORD_OR_DECISION: 'keywordOrDecision',
});

/**
 * @typedef {object} ConditionEntry World Info entry
 * @property {string} [world] Name of the lorebook
 * @property {number} [uid] Id of the entry within its lorebook
 * @property {string} [comment] Title
 * @property {string} [decisionMode] One of `DECISION_MODES`
 * @property {string} [decisionCondition] When the entry should be active, in the words of the author
 */

/**
 * @typedef {'met'|'notMet'|'unresolved'} ConditionOutcome
 * @typedef {'dry_run'|'no_condition'|'unknown_mode'|'request_limit'|'stopped'} ConditionReason
 */

/**
 * @typedef {object} ConditionResult
 * @property {ConditionOutcome} outcome What came out. `unresolved` is not a no: there was no answer.
 * @property {number} [probability] How likely it is met, if the connection reports it
 * @property {{code: ConditionReason|import('./contract.js').DecisionErrorCode, message: string}} [error] Why there was no answer
 */

/**
 * @typedef {object} ConditionReport What happened during one scan. Holds neither conditions nor chat text.
 * @property {boolean} isDryRun Whether it was only a preview. Nothing is asked then.
 * @property {number} total Entries with a condition in the active lorebooks
 * @property {number} filtered Not checked, because another setting kept them out, or they were active anyway
 * @property {number} byKeyword Not checked, because the keywords already decided
 * @property {number} met Condition met
 * @property {number} notMet Condition not met
 * @property {number} unresolved No answer
 * @property {number} activated Met, and also got past inclusion groups, probability and budget
 * @property {number} steps Scan steps in which something was asked
 * @property {number} requests Requests sent
 * @property {number} elapsed Time spent waiting, in milliseconds
 * @property {{inputTokens: number|null, outputTokens: number|null}} usage Reported by the connection, or null
 * @property {string|null} model Model that answered
 * @property {{code: string, message: string}|null} error First reason for a missing answer
 * @property {({world: string|undefined, uid: number|undefined, comment: string|undefined} & ConditionResult)[]} entries Result of each checked entry
 */

/**
 * @param {ConditionEntry} entry World Info entry
 * @returns {string|null} Mode, or null for a value this version does not know
 */
export function getDecisionMode(entry) {
    const mode = entry.decisionMode;
    // Almost every entry ends here, and a scan asks for thousands of them.
    if (!mode || mode === DECISION_MODES.OFF) return DECISION_MODES.OFF;
    return Object.values(DECISION_MODES).includes(mode) ? mode : null;
}

/** Checks the conditions of one scan. Create one for each scan. */
export class ConditionChecks {
    /** @type {Map<ConditionEntry, ConditionResult>} Latest result of each entry */
    #results = new Map();
    /** @type {Set<ConditionEntry>} */
    #byKeyword = new Set();
    /** @type {Map<ConditionEntry, string>} Condition with its macros filled in. Once per scan, because macros can be random. */
    #conditions = new Map();
    /** @type {Map<string, Map<string, ConditionResult>>} Answers by state and condition */
    #answers = new Map();
    /** @type {{code: any, message: string}|null} Why nothing can be asked anymore */
    #stopped = null;
    #stats = { steps: 0, requests: 0, elapsed: 0, inputTokens: null, outputTokens: null, model: null };

    /**
     * @param {object} options Options
     * @param {(state: object, questions: Record<string, import('./contract.js').DecisionQuestion>, timeout: number) => Promise<import('./service.js').DecisionResult>} options.evaluate Asks the connection
     * @param {number} options.timeout Time for the whole scan, in milliseconds
     * @param {number} options.maxRequests Requests for the whole scan. 0: no limit.
     * @param {number} [options.threshold] Likelihood from which a condition is met, if the connection reports one
     * @param {(text: string) => string} [options.substitute] Fills in macros
     * @param {(entry: ConditionEntry) => string} [options.writeCondition] Gets a condition for an entry that has none. Its macros are filled in already.
     * @param {boolean} [options.isDryRun] Whether nothing may be asked
     */
    constructor({ evaluate, timeout, maxRequests, threshold, substitute = text => text, writeCondition = () => '', isDryRun = false }) {
        this.evaluate = evaluate;
        this.timeout = timeout;
        this.maxRequests = maxRequests;
        this.threshold = threshold;
        this.substitute = substitute;
        this.writeCondition = writeCondition;
        this.isDryRun = isDryRun;
    }

    /**
     * Notes that the keywords of an entry already decided.
     * @param {ConditionEntry} entry Entry
     */
    skip(entry) {
        this.#byKeyword.add(entry);
    }

    /**
     * Notes that an entry could not be checked.
     * @param {ConditionEntry} entry Entry
     * @param {any} code Reason
     * @param {string} message Reason for people
     */
    fail(entry, code, message) {
        this.#results.set(entry, { outcome: 'unresolved', error: { code, message } });
    }

    /**
     * Checks the conditions of entries. Entries with the same state share requests, and the same condition is asked once.
     * @template {ConditionEntry} T
     * @param {T[]} entries Entries of this scan step
     * @param {(entry: T) => object|null} getState Gets what the condition is judged by. Null: there is nothing to judge it by. Return the same object for the same state where possible.
     * @returns {Promise<Set<T>>} Entries whose condition is met
     */
    async run(entries, getState) {
        /** @type {Map<object, string>} */
        const keys = new Map();
        /** @type {Map<string, {state: object, conditions: Map<string, T[]>}>} */
        const groups = new Map();

        for (const entry of entries) {
            this.#byKeyword.delete(entry);
            // Before anything else: a preview must not run macros either, some of them change variables.
            if (this.isDryRun) {
                this.fail(entry, 'dry_run', 'Conditions are not checked in a preview.');
                continue;
            }
            const condition = this.#getCondition(entry);
            if (!condition) {
                this.fail(entry, 'no_condition', 'The entry has no condition.');
                continue;
            }
            if (condition.length > DECISION_LIMITS.MAX_TEXT_LENGTH / 2) {
                this.fail(entry, 'too_large', 'The condition is too long.');
                continue;
            }
            const state = getState(entry);
            if (!state) {
                this.#results.set(entry, { outcome: 'notMet' });
                continue;
            }
            if (!keys.has(state)) keys.set(state, JSON.stringify(state));
            const key = keys.get(state);
            const known = this.#answers.get(key)?.get(condition);
            if (known) {
                this.#results.set(entry, known);
                continue;
            }
            if (!groups.has(key)) groups.set(key, { state, conditions: new Map() });
            const { conditions } = groups.get(key);
            if (!conditions.has(condition)) conditions.set(condition, []);
            conditions.get(condition).push(entry);
        }

        if (groups.size) {
            const startedAt = performance.now();
            const timeLeft = this.timeout - this.#stats.elapsed;
            const requestsLeft = this.maxRequests > 0 ? this.maxRequests - this.#stats.requests : Infinity;
            this.#stats.steps++;
            await Promise.all([...groups].map(([key, group], index) => this.#check(key, group, index < requestsLeft, timeLeft)));
            this.#stats.elapsed += performance.now() - startedAt;
        }

        return new Set(entries.filter(x => this.#results.get(x)?.outcome === 'met'));
    }

    /**
     * @param {string} key State as text
     * @param {{state: object, conditions: Map<string, ConditionEntry[]>}} group Conditions about this state, with their entries
     * @param {boolean} isWithinLimit Whether there is a request left for it
     * @param {number} timeLeft Time left, in milliseconds
     */
    async #check(key, { state, conditions }, isWithinLimit, timeLeft) {
        const texts = [...conditions.keys()];
        if (!this.#answers.has(key)) this.#answers.set(key, new Map());
        const save = (text, /** @type {ConditionResult} */ result) => {
            this.#answers.get(key).set(text, result);
            for (const entry of conditions.get(text)) this.#results.set(entry, result);
        };
        const failAll = error => texts.forEach(text => save(text, { outcome: 'unresolved', error }));

        if (this.#stopped) return failAll(this.#stopped);
        if (!isWithinLimit) return failAll({ code: 'request_limit', message: 'The most requests for one reply were reached.' });
        if (timeLeft <= 0) return failAll({ code: 'timeout', message: 'The decision took too long.' });

        let result;
        try {
            const questions = Object.fromEntries(texts.map((text, index) => [`c${index}`, {
                type: /** @type {const} */ ('boolean'),
                instruction: `Is this condition met? ${text}`,
                ...(this.threshold === undefined ? {} : { threshold: this.threshold }),
            }]));
            result = await this.evaluate(state, questions, timeLeft);
        } catch (error) {
            return failAll({ code: error?.code ?? 'provider', message: error?.message ?? 'The decision request failed.' });
        }

        this.#stats.requests += result.requests;
        this.#stats.model = result.model ?? this.#stats.model;
        for (const field of /** @type {const} */ (['inputTokens', 'outputTokens'])) {
            const value = result.usage[field];
            if (value !== null) this.#stats[field] = (this.#stats[field] ?? 0) + value;
        }
        if (result.error && FATAL_ERRORS.includes(result.error.code)) this.#stopped = result.error;

        texts.forEach((text, index) => {
            const answer = result.answers[`c${index}`];
            const isAnswered = answer.status === 'ok';
            save(text, {
                outcome: isAnswered ? (answer.value ? 'met' : 'notMet') : 'unresolved',
                ...(answer.probability === undefined ? {} : { probability: answer.probability }),
                ...(isAnswered ? {} : { error: answer.error ?? { code: 'invalid_response', message: 'The connection did not decide.' } }),
            });
        });
    }

    /**
     * @param {ConditionEntry} entry Entry
     * @returns {string} Condition
     */
    #getCondition(entry) {
        if (!this.#conditions.has(entry)) {
            const text = typeof entry.decisionCondition === 'string' ? entry.decisionCondition.trim() : '';
            this.#conditions.set(entry, text ? this.substitute(text).trim() : this.writeCondition(entry));
        }
        return this.#conditions.get(entry);
    }

    /**
     * @param {ConditionEntry[]} entries All entries of the active lorebooks
     * @param {(entry: ConditionEntry) => boolean} isActivated Whether an entry is in the prompt
     * @returns {ConditionReport} Summary
     */
    getReport(entries, isActivated) {
        const results = [...this.#results];
        const count = outcome => results.filter(([, x]) => x.outcome === outcome).length;
        const { inputTokens, outputTokens, elapsed, ...stats } = this.#stats;
        const total = entries.filter(x => getDecisionMode(x) !== DECISION_MODES.OFF).length;
        const byKeyword = [...this.#byKeyword].filter(x => !this.#results.has(x)).length;
        return {
            isDryRun: this.isDryRun,
            total,
            filtered: total - byKeyword - results.length,
            byKeyword,
            met: count('met'),
            notMet: count('notMet'),
            unresolved: count('unresolved'),
            activated: results.filter(([entry, x]) => x.outcome === 'met' && isActivated(entry)).length,
            ...stats,
            elapsed: Math.round(elapsed),
            usage: { inputTokens, outputTokens },
            error: results.find(([, x]) => x.error)?.[1].error ?? null,
            entries: results.map(([{ world, uid, comment }, result]) => ({ world, uid, comment, ...result })),
        };
    }
}
