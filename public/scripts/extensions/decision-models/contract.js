/**
 * The decision contract: what a caller may ask, what a connection may answer, and how both are checked.
 * This module has no imports and no side effects. It does not know connections, requests or the page.
 *
 * A decision is data. Nothing here, and nothing that uses it, may run text that came from a model.
 */

export const DECISION_API_VERSION = 1;

export const QUESTION_TYPES = Object.freeze({
    CHOICE: 'choice',
    BOOLEAN: 'boolean',
    SCORE: 'score',
});

export const ANSWER_STATUS = Object.freeze({
    /** The question was answered, and the answer is in `value` */
    OK: 'ok',
    /** The connection answered, but could not or would not decide */
    UNKNOWN: 'unknown',
    /** There is no usable answer. This is not a "no" */
    ERROR: 'error',
    /** The connection cannot answer this kind of question, or not with the requested certainty */
    UNSUPPORTED: 'unsupported',
    /** The request was cancelled first */
    CANCELLED: 'cancelled',
});

export const RESULT_STATUS = Object.freeze({
    /** Every question has an answer, or the connection said it does not know */
    COMPLETE: 'complete',
    /** Some questions have an answer */
    PARTIAL: 'partial',
    /** No question has an answer */
    FAILED: 'failed',
    CANCELLED: 'cancelled',
});

export const DECISION_LIMITS = Object.freeze({
    MAX_OPTIONS: 255,
    MIN_LEVELS: 2,
    MAX_LEVELS: 10,
    MAX_QUESTIONS: 20000,
    MAX_TEXT_LENGTH: 20000,
    MAX_STATE_DEPTH: 60,
});

/**
 * Errors after which the same connection will not answer the next request either
 * @type {readonly string[]}
 */
export const FATAL_ERRORS = Object.freeze(['auth', 'network', 'cancelled', 'timeout', 'disabled', 'no_profile', 'profile_not_found', 'unsupported_profile']);

/** Yes-likelihood from which a boolean counts as true, when the caller does not set one. */
export const DEFAULT_BOOLEAN_THRESHOLD = 0.5;

/**
 * @typedef {'choice'|'boolean'|'score'} DecisionQuestionType
 * @typedef {'ok'|'unknown'|'error'|'unsupported'|'cancelled'} DecisionAnswerStatus
 * @typedef {'complete'|'partial'|'failed'|'cancelled'} DecisionResultStatus
 * @typedef {'invalid_request'|'disabled'|'no_profile'|'profile_not_found'|'unsupported_profile'|'auth'|'rate_limited'|'overloaded'|'too_large'|'timeout'|'cancelled'|'network'|'provider'|'invalid_response'|'refused'} DecisionErrorCode
 */

/**
 * @typedef {object} DecisionOption One thing that can be chosen
 * @property {string} id Returned as the answer. Never interpreted.
 * @property {string} [label] Name the model sees. Default: the id.
 * @property {string} [description] When to choose this option
 */

/**
 * @typedef {object} DecisionQuestion
 * @property {DecisionQuestionType} type Kind of question
 * @property {string} instruction What to decide about the state
 * @property {(string|DecisionOption)[]} [options] choice: what can be chosen
 * @property {string[]} [levels] score: names of the levels, from lowest to highest
 * @property {{true?: string, false?: string}} [criteria] boolean: what counts as yes and as no
 * @property {number} [threshold] boolean: yes-likelihood from which the answer is true. Needs a connection that reports likelihoods.
 * @property {number} [minConfidence] choice, score: below this confidence the answer is unknown. Needs a connection that reports confidence.
 * @property {boolean} [allowUnknown=false] Lets a connection that supports it answer "unknown"
 */

/**
 * @typedef {object} DecisionAnswer
 * @property {DecisionQuestionType} type Kind of question
 * @property {DecisionAnswerStatus} status Whether there is an answer. Only `ok` has a value.
 * @property {string|boolean|number} [value] choice: id of the option. boolean: true or false. score: 0 for the lowest level, up to the number of levels minus 1. It can lie between two levels.
 * @property {number} [level] score: index of the closest level
 * @property {string} [label] score: name of the closest level
 * @property {number} [probability] boolean: how likely "yes" is, if the connection reports it
 * @property {Record<string, number>} [probabilities] choice: likelihood for each option id. score: for each level index.
 * @property {number} [confidence] choice, score: certainty reported by the connection
 * @property {DecisionErrorInfo} [error] Why there is no answer
 */

/**
 * @typedef {object} DecisionErrorInfo
 * @property {DecisionErrorCode} code Stable code
 * @property {string} message Text for people. Never contains a key or the state.
 * @property {number} [status] HTTP status of the provider, if there was one
 */

/** A decision that could not be made. The message is safe to show. */
export class DecisionError extends Error {
    /**
     * @param {DecisionErrorCode} code Stable code
     * @param {string} message Text for people
     * @param {{status?: number, retryAfter?: number, cause?: any}} [details] HTTP status, and the wait in milliseconds the provider asked for
     */
    constructor(code, message, { status, retryAfter, cause } = {}) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'DecisionError';
        this.code = code;
        this.status = status;
        this.retryAfter = retryAfter;
    }

    /** @returns {DecisionErrorInfo} Plain object for a result */
    toInfo() {
        return { code: this.code, message: this.message, ...(this.status ? { status: this.status } : {}) };
    }
}

/**
 * @param {string} message What is wrong with the request
 * @returns {never}
 */
function reject(message) {
    throw new DecisionError('invalid_request', message);
}

/**
 * @param {any} value Value to check
 * @returns {boolean} True for a finite number from 0 to 1
 */
function isRatio(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * @param {any} value Value to check
 * @param {string} field Name for the error message
 * @param {{required?: boolean}} [options] Options
 * @returns {string} Trimmed text
 */
function checkText(value, field, { required = false } = {}) {
    if (value === undefined || value === null) {
        return required ? reject(`${field} is missing.`) : '';
    }
    if (typeof value !== 'string') {
        return reject(`${field} must be a text.`);
    }
    const text = value.trim();
    if (required && !text) {
        return reject(`${field} is empty.`);
    }
    if (text.length > DECISION_LIMITS.MAX_TEXT_LENGTH) {
        return reject(`${field} is too long.`);
    }
    return text;
}

/**
 * @param {any} value Value to check
 * @param {string} field Name for the error message
 * @returns {number|undefined} Number from 0 to 1
 */
function checkRatio(value, field) {
    if (value === undefined || value === null) {
        return undefined;
    }
    return isRatio(value) ? value : reject(`${field} must be a number from 0 to 1.`);
}

/**
 * @typedef {object} NormalizedQuestion
 * @property {string} id Id given by the caller
 * @property {DecisionQuestionType} type Kind of question
 * @property {string} instruction What to decide
 * @property {{id: string, name: string, description: string}[]} options choice: options. `name` is unique and is what the model sees.
 * @property {string[]} levels score: level names
 * @property {{true: string, false: string}|null} criteria boolean: what counts as yes and no
 * @property {number|undefined} threshold boolean: requested threshold
 * @property {number|undefined} minConfidence choice, score: requested certainty
 * @property {boolean} allowUnknown Whether "unknown" may be answered
 */

/**
 * @param {any} options Options given by the caller
 * @param {string} field Name for the error message
 * @returns {{id: string, name: string, description: string}[]} Options with unique names
 */
function normalizeOptions(options, field) {
    if (!Array.isArray(options) || options.length === 0) {
        return reject(`${field} needs at least one option.`);
    }
    if (options.length > DECISION_LIMITS.MAX_OPTIONS) {
        return reject(`${field} has more than ${DECISION_LIMITS.MAX_OPTIONS} options.`);
    }
    const ids = new Set();
    const names = new Set();
    return options.map((option, index) => {
        const entry = typeof option === 'string' ? { id: option } : option;
        if (!entry || typeof entry !== 'object') {
            return reject(`${field}, option ${index + 1} must be a text or an object with an id.`);
        }
        const id = checkText(entry.id, `${field}, option ${index + 1} id`, { required: true });
        if (ids.has(id)) {
            return reject(`${field} has the option "${id}" twice.`);
        }
        ids.add(id);
        const label = checkText(entry.label, `${field}, option "${id}" label`) || id;
        let name = label;
        for (let suffix = 2; names.has(name); suffix++) {
            name = `${label} (${suffix})`;
        }
        names.add(name);
        return { id, name, description: checkText(entry.description, `${field}, option "${id}" description`) };
    });
}

/**
 * Checks one question and fills in what is missing.
 * @param {string} id Id of the question
 * @param {any} question Question given by the caller
 * @returns {NormalizedQuestion} Checked copy
 */
export function normalizeQuestion(id, question) {
    const field = `Question "${id}"`;
    if (!question || typeof question !== 'object' || Array.isArray(question)) {
        return reject(`${field} must be an object.`);
    }
    if (!Object.values(QUESTION_TYPES).includes(question.type)) {
        return reject(`${field} has an unknown type. Use one of: ${Object.values(QUESTION_TYPES).join(', ')}.`);
    }

    /** @type {NormalizedQuestion} */
    const result = {
        id,
        type: question.type,
        instruction: checkText(question.instruction, `${field} instruction`, { required: true }),
        options: [],
        levels: [],
        criteria: null,
        threshold: undefined,
        minConfidence: undefined,
        allowUnknown: question.allowUnknown === true,
    };

    switch (question.type) {
        case QUESTION_TYPES.CHOICE:
            result.options = normalizeOptions(question.options, field);
            result.minConfidence = checkRatio(question.minConfidence, `${field} minConfidence`);
            break;
        case QUESTION_TYPES.SCORE: {
            const levels = question.levels;
            if (!Array.isArray(levels) || levels.length < DECISION_LIMITS.MIN_LEVELS || levels.length > DECISION_LIMITS.MAX_LEVELS) {
                return reject(`${field} needs ${DECISION_LIMITS.MIN_LEVELS} to ${DECISION_LIMITS.MAX_LEVELS} levels.`);
            }
            result.levels = levels.map((level, index) => checkText(level, `${field}, level ${index + 1}`, { required: true }));
            if (new Set(result.levels).size !== result.levels.length) {
                return reject(`${field} has the same level twice.`);
            }
            result.minConfidence = checkRatio(question.minConfidence, `${field} minConfidence`);
            break;
        }
        case QUESTION_TYPES.BOOLEAN: {
            if (question.criteria !== undefined && question.criteria !== null) {
                const yes = checkText(question.criteria.true, `${field} criteria.true`);
                const no = checkText(question.criteria.false, `${field} criteria.false`);
                result.criteria = yes || no ? { true: yes, false: no } : null;
            }
            result.threshold = checkRatio(question.threshold, `${field} threshold`);
            break;
        }
    }
    return result;
}

/**
 * Checks the state and takes a copy, so that later changes of the caller do not reach a running request.
 * @param {any} state Text, object or list
 * @returns {string|object} Plain copy
 */
export function normalizeState(state) {
    if (typeof state === 'string') {
        return state.trim() ? state : reject('The state is empty.');
    }
    if (!state || typeof state !== 'object') {
        return reject('The state must be a text, an object or a list.');
    }
    const parents = new Set();
    const copy = (value, depth) => {
        if (depth > DECISION_LIMITS.MAX_STATE_DEPTH) {
            return reject('The state is nested too deeply.');
        }
        if (value === null || typeof value === 'string' || typeof value === 'boolean') {
            return value;
        }
        if (typeof value === 'number') {
            return Number.isFinite(value) ? value : reject('The state contains a number that is not finite.');
        }
        if (typeof value !== 'object') {
            return reject(`The state contains a ${typeof value}. Only plain data can be evaluated.`);
        }
        if (parents.has(value)) {
            return reject('The state refers to itself.');
        }
        parents.add(value);
        const result = Array.isArray(value)
            ? value.map(item => item === undefined ? null : copy(item, depth + 1))
            : Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, copy(item, depth + 1)]));
        parents.delete(value);
        return result;
    };
    return copy(state, 1);
}

/**
 * Checks all questions.
 * @param {any} questions Questions by id
 * @returns {NormalizedQuestion[]} Checked copies, in the given order
 */
export function normalizeQuestions(questions) {
    if (!questions || typeof questions !== 'object' || Array.isArray(questions)) {
        return reject('The questions must be an object with an id for each question.');
    }
    const entries = Object.entries(questions);
    if (entries.length === 0) {
        return reject('There is no question.');
    }
    if (entries.length > DECISION_LIMITS.MAX_QUESTIONS) {
        return reject(`There are more than ${DECISION_LIMITS.MAX_QUESTIONS} questions.`);
    }
    return entries.map(([id, question]) => normalizeQuestion(id, question));
}

/**
 * What an adapter read from the provider for one question, before it is checked against the question.
 * @typedef {object} RawAnswer
 * @property {boolean} [unknown] The connection said that it does not know
 * @property {boolean} [refused] The model declined to answer
 * @property {any} [value] choice: option name. boolean: true or false. score: number, or the name of a level.
 * @property {any} [probability] boolean: likelihood of "yes"
 * @property {any} [probabilities] choice: by option name. score: by level index.
 * @property {any} [confidence] Reported certainty
 */

/**
 * @param {DecisionQuestionType} type Kind of question
 * @param {DecisionErrorInfo} error What went wrong
 * @returns {DecisionAnswer} Answer without a value
 */
export function createErrorAnswer(type, error) {
    const status = error.code === 'cancelled' ? ANSWER_STATUS.CANCELLED : ANSWER_STATUS.ERROR;
    return { type, status, error };
}

/**
 * @param {any} probabilities Likelihoods reported by the provider
 * @param {Map<string, string>} keys Expected names, and what they are called in the result
 * @returns {Record<string, number>|null|undefined} Likelihoods with the names of the result, undefined if none were reported, null if they are not valid
 */
function readProbabilities(probabilities, keys) {
    if (probabilities === undefined || probabilities === null) {
        return undefined;
    }
    if (typeof probabilities !== 'object' || Array.isArray(probabilities)) {
        return null;
    }
    const entries = Object.entries(probabilities);
    if (entries.some(([key, value]) => !keys.has(key) || !isRatio(value))) {
        return null;
    }
    return Object.fromEntries(entries.map(([key, value]) => [keys.get(key), value]));
}

/**
 * Checks what a provider answered against the question. Nothing that fails the check reaches the caller as a value.
 * @param {NormalizedQuestion} question Question that was asked
 * @param {RawAnswer|undefined} raw Answer of the provider
 * @returns {DecisionAnswer} Checked answer
 */
export function finalizeAnswer(question, raw) {
    const { type } = question;
    const invalid = message => createErrorAnswer(type, { code: 'invalid_response', message });
    const unsupported = message => /** @type {DecisionAnswer} */ ({ type, status: ANSWER_STATUS.UNSUPPORTED, error: { code: 'unsupported_profile', message } });

    if (!raw || typeof raw !== 'object') {
        return invalid('The connection did not answer this question.');
    }
    if (raw.refused === true) {
        return createErrorAnswer(type, { code: 'refused', message: 'The model refused to answer this question.' });
    }
    if (raw.unknown === true) {
        return question.allowUnknown
            ? { type, status: ANSWER_STATUS.UNKNOWN }
            : invalid('The connection answered "unknown", which this question does not allow.');
    }

    if (type === QUESTION_TYPES.BOOLEAN) {
        if (raw.probability !== undefined && raw.probability !== null) {
            return isRatio(raw.probability)
                ? { type, status: ANSWER_STATUS.OK, value: raw.probability >= (question.threshold ?? DEFAULT_BOOLEAN_THRESHOLD), probability: raw.probability }
                : invalid('The reported probability is not a number from 0 to 1.');
        }
        if (typeof raw.value !== 'boolean') {
            return invalid('The answer is neither yes nor no.');
        }
        return question.threshold === undefined
            ? { type, status: ANSWER_STATUS.OK, value: raw.value }
            : unsupported('This connection does not report probabilities, so a threshold cannot be applied.');
    }

    const confidence = raw.confidence ?? undefined;
    if (confidence !== undefined && !isRatio(confidence)) {
        return invalid('The reported confidence is not a number from 0 to 1.');
    }

    /** @type {Partial<DecisionAnswer>} */
    let decided;
    /** @type {Map<string, string>} */
    let names;
    if (type === QUESTION_TYPES.CHOICE) {
        const option = question.options.find(x => x.name === raw.value);
        if (!option) {
            return invalid('The answer is not one of the options.');
        }
        decided = { value: option.id };
        names = new Map(question.options.map(x => [x.name, x.id]));
    } else {
        const value = typeof raw.value === 'string' ? question.levels.indexOf(raw.value) : raw.value;
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > question.levels.length - 1) {
            return invalid('The answer is not on the scale.');
        }
        const level = Math.round(value);
        decided = { value, level, label: question.levels[level] };
        names = new Map(question.levels.map((_, index) => [String(index), String(index)]));
    }

    const probabilities = readProbabilities(raw.probabilities, names);
    if (probabilities === null) {
        return invalid('The reported probabilities do not match the question.');
    }
    const certainty = { ...(probabilities ? { probabilities } : {}), ...(confidence === undefined ? {} : { confidence }) };

    if (question.minConfidence !== undefined) {
        if (confidence === undefined) {
            return unsupported('This connection does not report its confidence, so a minimum cannot be applied.');
        }
        if (confidence < question.minConfidence) {
            return { type, status: ANSWER_STATUS.UNKNOWN, ...certainty };
        }
    }
    return { type, status: ANSWER_STATUS.OK, ...decided, ...certainty };
}

/**
 * @param {DecisionAnswer[]} answers Answers to all questions
 * @returns {DecisionResultStatus} Status of the whole request
 */
export function getResultStatus(answers) {
    const answered = answers.filter(x => x.status === ANSWER_STATUS.OK || x.status === ANSWER_STATUS.UNKNOWN).length;
    if (answered === answers.length) {
        return RESULT_STATUS.COMPLETE;
    }
    if (answered > 0) {
        return RESULT_STATUS.PARTIAL;
    }
    return answers.some(x => x.status === ANSWER_STATUS.CANCELLED) ? RESULT_STATUS.CANCELLED : RESULT_STATUS.FAILED;
}
