import http from 'node:http';
import { EventEmitter } from 'node:events';
import express from 'express';

/**
 * Requests that outlive the connection they came in on.
 *
 * A client that sends the header below gets its answer as usual. If the connection drops, the route keeps working,
 * its answer is kept in memory, and the client can pick up the rest with `/api/resumable/attach`.
 *
 * The routes know nothing about this. They see a stand-in for the connection, which only closes
 * when the client says that it's done, or when nobody came back for too long.
 */

/** Names the request. The client makes the ID up. Answers that can be resumed carry the same header. */
export const RESUMABLE_HEADER = 'X-Resumable-Request';

const ID_PATTERN = /^[\w-]{16,64}$/;

/**
 * @typedef {object} ResumableLimits
 * @property {number} unattended How long a route may keep working without a client, in milliseconds
 * @property {number} retention How long a finished answer waits for its client, in milliseconds
 * @property {number} maxPerUser How many answers are kept per user. The oldest finished ones go first.
 * @property {number} maxBytes The largest answer that is kept, in bytes
 */

/** @type {ResumableLimits} */
const DEFAULT_LIMITS = Object.freeze({
    unattended: 30 * 60 * 1000,
    retention: 12 * 60 * 60 * 1000,
    maxPerUser: 50,
    maxBytes: 64 * 1024 * 1024,
});

/**
 * What a route sees in place of the client's connection.
 */
class ConnectionStandIn extends EventEmitter {
    /** @param {import('node:net').Socket} socket The actual connection */
    constructor(socket) {
        super();
        this.remoteAddress = socket?.remoteAddress;
        this.remotePort = socket?.remotePort;
        this.encrypted = /** @type {any} */ (socket)?.encrypted;
        this.destroyed = false;
    }

    close() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.emit('close');
    }
}

/**
 * An answer while it's being written, and afterwards until the client has it.
 */
class ResumableAnswer {
    /** @type {Buffer[]} */
    #chunks = [];
    /** @type {Set<import('express').Response>} */
    #clients = new Set();
    /** @type {NodeJS.Timeout|undefined} */
    #timer;

    /**
     * @param {string} id ID of the request
     * @param {ConnectionStandIn} connection The connection the route sees
     * @param {ResumableLimits} limits Limits
     * @param {() => void} onDiscard Called once, when the answer can't be picked up any longer
     */
    constructor(id, connection, limits, onDiscard) {
        this.id = id;
        this.connection = connection;
        this.limits = limits;
        this.onDiscard = onDiscard;
        this.status = 200;
        this.statusMessage = '';
        /** @type {import('node:http').OutgoingHttpHeaders} */
        this.headers = {};
        this.size = 0;
        this.started = false;
        this.ended = false;
        this.broken = false;
        this.discarded = false;
    }

    /**
     * The route has decided on the status and the headers.
     * @param {import('express').Response} response The response the route writes to
     */
    start(response) {
        if (this.started) return;
        this.started = true;
        this.status = response.statusCode;
        this.statusMessage = response.statusMessage;
        this.headers = { ...response.getHeaders() };
        // A client that comes back gets less than that
        delete this.headers['content-length'];
        for (const client of this.#clients) this.#sendHead(client);
    }

    /** @param {Buffer} chunk More of the answer */
    write(chunk) {
        if (this.ended || this.discarded || !chunk.length) return;
        if (this.size + chunk.length > this.limits.maxBytes) {
            console.warn(`The answer to resumable request ${this.id} is too large to keep. Stopping it.`);
            this.discard();
            return;
        }
        this.#chunks.push(chunk);
        this.size += chunk.length;
        for (const client of this.#clients) client.write(chunk);
    }

    /** @param {boolean} [broken] The route gave up in the middle of the answer */
    end(broken = false) {
        if (this.ended || this.discarded) return;
        this.ended = true;
        this.broken = broken;
        for (const client of this.#clients) this.#sendEnd(client);
        this.#clients.clear();
        this.#expireAfter(this.limits.retention);
    }

    /**
     * Sends the answer to a client, and what is still to come as it arrives.
     * @param {import('express').Response} client Response to the client
     * @param {number} offset How many bytes the client has already
     */
    attach(client, offset) {
        clearTimeout(this.#timer);
        this.#clients.add(client);
        client.on('close', () => {
            if (!this.#clients.delete(client) || this.#clients.size || this.ended || this.discarded) return;
            console.info(`The client of resumable request ${this.id} is gone. Keeping its answer.`);
            this.#expireAfter(this.limits.unattended);
        });

        if (this.started) this.#sendHead(client);
        for (const chunk of this.#chunks) {
            if (offset < chunk.length) client.write(offset ? chunk.subarray(offset) : chunk);
            offset = Math.max(0, offset - chunk.length);
        }
        if (this.ended) {
            this.#clients.delete(client);
            this.#sendEnd(client);
            this.#expireAfter(this.limits.retention);
        }
    }

    /** Forgets the answer without touching the client or the route. For a request that no route answered. */
    abandon() {
        this.#clients.clear();
        this.ended = true;
        this.discard();
    }

    /** Stops the route if it's still working, and forgets the answer. */
    discard() {
        if (this.discarded) return;
        this.discarded = true;
        clearTimeout(this.#timer);
        this.#chunks = [];
        for (const client of this.#clients) client.destroy();
        this.#clients.clear();
        this.onDiscard();
        if (!this.ended) this.connection.close();
    }

    /** @param {import('express').Response} client Response to the client */
    #sendHead(client) {
        client.status(this.status);
        client.statusMessage = this.statusMessage;
        for (const [name, value] of Object.entries(this.headers)) {
            if (value !== undefined) client.setHeader(name, value);
        }
        client.setHeader(RESUMABLE_HEADER, this.id);
        client.flushHeaders();
    }

    /** @param {import('express').Response} client Response to the client */
    #sendEnd(client) {
        // A broken answer must not look complete
        this.broken ? client.destroy() : client.end();
    }

    /** @param {number} time Time in milliseconds */
    #expireAfter(time) {
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.discard(), time);
        this.#timer.unref();
    }
}

/**
 * Creates a response that writes into an answer instead of a connection.
 * @param {import('express').Request} request Request of the client
 * @param {import('express').Response} response Response to the client. Gives the new one its Express methods.
 * @param {ResumableAnswer} answer Answer to write into
 * @returns {import('express').Response} Response for the route
 */
function createDetachedResponse(request, response, answer) {
    const detached = /** @type {any} */ (new http.ServerResponse(request));
    Object.setPrototypeOf(detached, Object.getPrototypeOf(response));
    detached.req = request;
    detached.locals = response.locals;
    detached.socket = answer.connection;

    const toBuffer = (chunk, encoding) => typeof chunk === 'string' ? Buffer.from(chunk, encoding) : Buffer.from(chunk);
    const finish = (broken) => {
        if (answer.ended) return;
        answer.end(broken);
        process.nextTick(() => {
            if (!broken) detached.emit('finish');
            detached.emit('close');
        });
    };

    Object.defineProperties(detached, {
        headersSent: { get: () => answer.started },
        writableEnded: { get: () => answer.ended },
        writableFinished: { get: () => answer.ended && !answer.broken },
        finished: { get: () => answer.ended, set: () => { } },
        destroyed: { get: () => answer.broken, set: () => { } },
    });

    detached.flushHeaders = () => answer.start(detached);
    detached.writeHead = (status, message, headers) => {
        if (typeof message !== 'string') [message, headers] = [undefined, message];
        detached.statusCode = status;
        if (message) detached.statusMessage = message;
        for (const [name, value] of Object.entries(headers ?? {})) detached.setHeader(name, value);
        answer.start(detached);
        return detached;
    };
    detached.write = (chunk, encoding, callback) => {
        if (typeof encoding === 'function') [encoding, callback] = [undefined, encoding];
        answer.start(detached);
        answer.write(toBuffer(chunk, encoding));
        if (callback) process.nextTick(callback);
        return true;
    };
    detached.end = (chunk, encoding, callback) => {
        if (typeof chunk === 'function') [chunk, callback] = [undefined, chunk];
        if (typeof encoding === 'function') [encoding, callback] = [undefined, encoding];
        answer.start(detached);
        if (chunk !== undefined && chunk !== null) answer.write(toBuffer(chunk, encoding));
        if (callback) detached.once('finish', callback);
        finish(false);
        return detached;
    };
    detached.destroy = () => {
        finish(true);
        return detached;
    };

    return detached;
}

/**
 * Creates a router that runs the given routes, and keeps the answers that clients ask to keep.
 * @param {import('express').Router} routes Routes of the API
 * @param {Partial<ResumableLimits>} [limits] Limits that differ from the default
 * @returns {import('express').Router} Router to use in place of the routes
 */
export function resumableRequests(routes, limits = {}) {
    const effectiveLimits = { ...DEFAULT_LIMITS, ...limits };
    /** @type {Map<string, ResumableAnswer>} Oldest first */
    const answers = new Map();

    const ownerOf = (request) => `${request.user?.profile?.handle ?? ''}:`;
    const find = (request) => answers.get(ownerOf(request) + request.body?.id);

    const makeRoom = (owner) => {
        const own = [...answers].filter(([key]) => key.startsWith(owner)).map(([, answer]) => answer);
        const surplus = own.length - effectiveLimits.maxPerUser + 1;
        if (surplus > 0) own.filter(answer => answer.ended).slice(0, surplus).forEach(answer => answer.discard());
    };

    const router = express.Router();

    // What became of a request. Lets a client find out whether it's worth dropping a connection that went quiet.
    router.post('/api/resumable/status', (request, response) => {
        const answer = find(request);
        response.send(answer ? { known: true, size: answer.size, ended: answer.ended } : { known: false });
    });

    // The answer, from the given byte on
    router.post('/api/resumable/attach', (request, response) => {
        const offset = request.body?.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0) return response.sendStatus(400);
        const answer = find(request);
        // There's nothing more to come from a route that gave up
        const exhausted = answer?.broken && offset === answer.size;
        if (!answer || exhausted || offset > answer.size) return response.sendStatus(404);
        answer.attach(response, offset);
    });

    // The client has the answer, or no longer wants it
    router.post('/api/resumable/release', (request, response) => {
        find(request)?.discard();
        response.sendStatus(204);
    });

    router.use((request, response, next) => {
        const id = request.get(RESUMABLE_HEADER);
        if (request.method !== 'POST' || !id || !ID_PATTERN.test(id)) return next();

        const owner = ownerOf(request);
        const key = owner + id;
        const existing = answers.get(key);
        // The same request again. It must not run twice.
        if (existing) return existing.attach(response, 0);

        makeRoom(owner);
        const { socket } = request;
        const connection = new ConnectionStandIn(socket);
        const answer = new ResumableAnswer(id, connection, effectiveLimits, () => answers.delete(key));
        answers.set(key, answer);
        answer.attach(response, 0);

        const detached = createDetachedResponse(request, response, answer);
        Object.defineProperty(request, 'socket', { value: connection, configurable: true });
        request.res = detached;

        routes(request, detached, (error) => {
            // The route failed in the middle of its answer
            if (answer.started) return detached.destroy();
            // No route took the request, or one failed at once. The app answers both, with nothing to keep.
            answer.abandon();
            Object.defineProperty(request, 'socket', { value: socket, configurable: true, writable: true });
            request.res = response;
            next(error);
        });
    });

    router.use(routes);
    return router;
}
