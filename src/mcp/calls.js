import crypto from 'node:crypto';
import { McpInputError } from './connections.js';

/** How long a call waits for the user. The browser cancels it earlier when the user stops the reply. */
const WAITING_TIME = 60 * 60 * 1000;

/**
 * @typedef {object} McpCallContext What a running call can use
 * @property {AbortSignal} signal Cancels the call
 * @property {(question: object) => Promise<object>} ask Asks the user something
 */

/**
 * Calls that wait for an answer of the user, by their id.
 * @type {Map<string, McpCall>}
 */
const waitingCalls = new Map();

/** A call of a tool that can ask the user something before it is done. */
export class McpCall {
    id = crypto.randomUUID();
    #controller = new AbortController();
    /** @type {{question: object, resolve: (answer: object) => void}[]} */
    #questions = [];
    #onQuestion = () => { };
    /** @type {NodeJS.Timeout|undefined} */
    #timer;
    #result;

    /**
     * Starts a call.
     * @param {string} user Handle of the user
     * @param {(context: McpCallContext) => Promise<object>} run Runs the tool
     */
    constructor(user, run) {
        this.user = user;
        const ask = question => new Promise(resolve => {
            if (this.#controller.signal.aborted) {
                return resolve({ action: 'cancel' });
            }
            this.#questions.push({ question, resolve });
            this.#onQuestion();
        });
        this.#result = run({ signal: this.#controller.signal, ask });
        // It can also fail while nobody waits for it, because the user is still thinking
        this.#result.catch(() => { });
    }

    /**
     * Gets a call that waits for the user.
     * @param {string} user Handle of the user
     * @param {string} id Id of the call
     * @returns {McpCall} The call
     */
    static get(user, id) {
        const call = waitingCalls.get(id);
        if (!call || call.user !== user) {
            throw new McpInputError('This question is not open anymore.');
        }
        return call;
    }

    /**
     * Waits until the call is done or has a question.
     * @returns {Promise<object>} The result of the tool, or the question with the id of the call
     */
    async next() {
        const asked = new Promise(resolve => this.#onQuestion = () => resolve(null));
        const result = this.#questions.length ? null : await Promise.race([this.#result, asked]);
        if (result) {
            return result;
        }
        waitingCalls.set(this.id, this);
        this.#timer = setTimeout(() => this.cancel(), WAITING_TIME).unref();
        return { callId: this.id, question: this.#questions[0].question };
    }

    /**
     * Answers the question that next() returned.
     * @param {{action: string, content?: object}} answer Answer of the user
     */
    answer(answer) {
        this.#stopWaiting();
        this.#questions.shift()?.resolve(answer);
    }

    /** Cancels the call. */
    cancel() {
        this.#stopWaiting();
        this.#controller.abort();
        this.#questions.splice(0).forEach(({ resolve }) => resolve({ action: 'cancel' }));
    }

    #stopWaiting() {
        waitingCalls.delete(this.id);
        clearTimeout(this.#timer);
    }
}
