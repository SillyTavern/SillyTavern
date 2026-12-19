import { power_user } from './power-user.js';
import { uuidv4 } from './utils.js';

/**
 * A fetch for generations that survives a lost connection, such as when a phone is locked.
 *
 * The server keeps working on the answer and holds on to it (see src/middleware/resumableRequests.js).
 * Once the server can be reached again, the body of the response goes on where it stopped,
 * so the code that reads it only notices a pause.
 */

const RESUMABLE_HEADER = 'X-Resumable-Request';

/** Pauses between attempts to reach the server, in milliseconds. The last one repeats. */
const RETRY_DELAYS = [0, 1000, 2000, 5000];
/** Attempts in a row that bring nothing new before the connection counts as lost for good. About five minutes. */
const MAX_ATTEMPTS = 60;
/** How long a connection may stay quiet before it's checked, once the page or the network was away. In milliseconds. */
const QUIET_TIME = 3000;

/** @type {boolean|null} */
let recoveryOverride = null;

/**
 * @typedef {object} RequestTracker
 * @property {string} [resumeId] ID of an earlier request. Its answer is picked up from the start, and nothing new is sent.
 * @property {(id: string) => void} onSend Called before the request is sent
 * @property {(id: string, isOver: boolean) => void} onEnd Called at the end. If it isn't over, the server may still have the answer.
 */

/** @type {WeakMap<AbortSignal, RequestTracker>} */
const trackers = new WeakMap();

/**
 * Follows the next generation request that uses a signal, however deep in the code it is sent.
 * @param {AbortSignal} signal Signal of the request
 * @param {RequestTracker} tracker What to do with it
 */
export function trackRequest(signal, tracker) {
    trackers.set(signal, tracker);
}

/**
 * Turns the recovery of interrupted replies on or off for this page, whatever the user's setting says.
 * The setting itself stays as it is. For apps that show SillyTavern and know that they lose the connection often.
 * @param {boolean|null} enabled Null goes back to the user's setting
 */
export function overrideReplyRecovery(enabled) {
    recoveryOverride = enabled;
}

/**
 * @returns {boolean} Whether replies are recovered after a lost connection
 */
export function isReplyRecoveryEnabled() {
    return recoveryOverride ?? !!power_user.recover_replies;
}

/**
 * Waits, but not any longer once the network or the page is back.
 * @param {number} time Time in milliseconds
 * @param {AbortSignal} signal Ends the wait too
 * @returns {Promise<void>}
 */
function pause(time, signal) {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            window.removeEventListener('online', done);
            document.removeEventListener('visibilitychange', onVisibility);
            signal.removeEventListener('abort', done);
            resolve();
        };
        const onVisibility = () => document.visibilityState === 'visible' && done();
        const timer = setTimeout(done, time);
        window.addEventListener('online', done);
        document.addEventListener('visibilitychange', onVisibility);
        signal.addEventListener('abort', done);
    });
}

/** One request and all the connections it takes. */
class ResumableRequest {
    /** @type {ReadableStreamDefaultReader<Uint8Array>|null} */
    #reader = null;
    /** Aborted to leave a connection, not the request */
    #connection = new AbortController();
    #offset = 0;
    #attempts = 0;
    #activity = 0;
    #finished = false;
    #checking = false;
    /** Aborted with the request */
    #ended = new AbortController();

    /**
     * @param {string} url URL
     * @param {RequestInit} init Options for fetch
     * @param {RequestTracker} [tracker] Follows the request
     */
    constructor(url, init, tracker) {
        this.id = tracker?.resumeId ?? uuidv4();
        this.tracker = tracker;
        this.url = url;
        this.init = init;
        this.signal = init.signal ?? this.#ended.signal;
        this.headers = { ...init.headers };
    }

    /**
     * @returns {Promise<Response>} The response. Its body goes on across connections.
     */
    async start() {
        this.signal.throwIfAborted();
        this.signal.addEventListener('abort', this.#onAbort);
        window.addEventListener('online', this.#onReturn);
        window.addEventListener('pagehide', this.#onPageHide);
        document.addEventListener('visibilitychange', this.#onReturn);

        try {
            this.tracker?.onSend(this.id);
            let response;
            try {
                if (this.tracker?.resumeId) throw new Error('The interrupted reply is no longer available on the server.');
                response = await this.#connect(this.url, { ...this.init, headers: { ...this.headers, [RESUMABLE_HEADER]: this.id } });
            } catch (error) {
                response = await this.#reconnect(error);
            }

            if (!response.headers.has(RESUMABLE_HEADER)) {
                // An older server, or an error that left nothing to resume
                this.#finish(true);
                return response;
            }
            if (!response.body) {
                this.#release();
                return response;
            }

            this.#reader = response.body.getReader();
            const { status, statusText, headers } = response;
            return new Response(this.#createBody(), { status, statusText, headers });
        } catch (error) {
            this.#finish();
            throw error;
        }
    }

    /** @returns {ReadableStream<Uint8Array>} The body, whichever connection it comes from */
    #createBody() {
        return new ReadableStream({
            pull: async (controller) => {
                try {
                    const value = await this.#read();
                    value ? controller.enqueue(value) : controller.close();
                } catch (error) {
                    this.#finish();
                    controller.error(error);
                }
            },
            cancel: () => this.#release(),
        });
    }

    /** @returns {Promise<Uint8Array|null>} More of the body, or null at its end */
    async #read() {
        for (; ;) {
            try {
                const { done, value } = await this.#reader.read();
                this.signal.throwIfAborted();
                if (done) {
                    this.#release();
                    return null;
                }
                this.#offset += value.byteLength;
                this.#attempts = 0;
                this.#activity++;
                return value;
            } catch (error) {
                const response = await this.#reconnect(error);
                this.#reader = response.body.getReader();
            }
        }
    }

    /**
     * Opens a connection that can be left without ending the request.
     * @param {string} url URL
     * @param {RequestInit} init Options for fetch
     * @returns {Promise<Response>} Response
     */
    #connect(url, init) {
        this.#connection = new AbortController();
        return fetch(url, { ...init, signal: this.#connection.signal });
    }

    /**
     * Asks the server for the rest of the answer until it can be reached.
     * @param {any} cause What ended the last connection. Thrown when there's no way on.
     * @returns {Promise<Response>} Response with the rest
     */
    async #reconnect(cause) {
        this.signal.throwIfAborted();
        console.info('The connection was lost during a generation. Asking the server for the rest.', cause);

        // A page in the background may be cut off for as long as it stays there
        while (this.#attempts < MAX_ATTEMPTS || document.visibilityState !== 'visible') {
            await pause(RETRY_DELAYS[Math.min(this.#attempts, RETRY_DELAYS.length - 1)], this.signal);
            this.signal.throwIfAborted();
            if (this.#finished) break;
            this.#attempts++;
            let response;
            try {
                response = await this.#connect('/api/resumable/attach', this.#post({ id: this.id, offset: this.#offset }));
            } catch {
                this.signal.throwIfAborted();
                continue;
            }
            if (response.headers.get(RESUMABLE_HEADER) === this.id && response.body) return response;
            // A proxy may answer while the server behind it is out of reach
            if (response.status < 502 || response.status > 504) break;
        }

        throw cause;
    }

    /** The network or the page is back. The connection may be dead without anyone having noticed. */
    #onReturn = async () => {
        if (document.visibilityState !== 'visible') return;
        this.#attempts = 0;
        if (this.#checking) return;
        this.#checking = true;

        const activity = this.#activity;
        const connection = this.#connection;
        const isQuiet = () => !this.#finished && activity === this.#activity && connection === this.#connection;
        for (; ;) {
            await new Promise(resolve => setTimeout(resolve, QUIET_TIME));
            if (!isQuiet()) break;
            try {
                const response = await fetch('/api/resumable/status', this.#post({ id: this.id }));
                const status = await response.json();
                // The server has more than what arrived. Otherwise the connection may well be fine.
                if (status.known && (status.ended || status.size > this.#offset) && isQuiet()) connection.abort();
            } catch {
                // Not reachable. The connection will fail on its own.
            }
        }
        this.#checking = false;
    };

    #onAbort = () => {
        this.#release();
        this.#connection.abort(this.signal.reason);
    };

    /** Leaving the page ends a generation, as it does without recovery. */
    #onPageHide = (/** @type {PageTransitionEvent} */ event) => {
        if (!event.persisted) this.#release();
    };

    /** Tells the server that the answer isn't needed any longer. That also stops a generation. */
    #release() {
        if (this.#finished) return;
        this.#finish(true);
        fetch('/api/resumable/release', { ...this.#post({ id: this.id }), keepalive: true }).catch(() => { });
    }

    /** @param {boolean} isOver Whether nothing is left on the server */
    #finish(isOver = false) {
        if (this.#finished) return;
        this.#finished = true;
        this.tracker?.onEnd(this.id, isOver);
        this.signal.removeEventListener('abort', this.#onAbort);
        window.removeEventListener('online', this.#onReturn);
        window.removeEventListener('pagehide', this.#onPageHide);
        document.removeEventListener('visibilitychange', this.#onReturn);
    }

    /**
     * @param {object} body Body
     * @returns {RequestInit} Options for a request about this one
     */
    #post(body) {
        return { method: 'POST', headers: this.headers, cache: 'no-store', body: JSON.stringify(body) };
    }
}

/**
 * Sends a generation request to the server. Use it like fetch, for routes of SillyTavern's own server.
 * If the user wants interrupted replies to be recovered, the response goes on after a lost connection.
 * @param {string} url URL
 * @param {RequestInit & {headers: Record<string, string>}} init Options for fetch. The headers need to include the CSRF token.
 * @returns {Promise<Response>} Response
 */
export async function fetchGeneration(url, init) {
    const tracker = trackers.get(init.signal);
    trackers.delete(init.signal);
    const isResumable = isReplyRecoveryEnabled() || tracker?.resumeId;
    return isResumable ? await new ResumableRequest(url, init, tracker).start() : await fetch(url, init);
}
