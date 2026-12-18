import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { once } from 'node:events';
import http from 'node:http';
import express from 'express';
import { resumableRequests } from '../src/middleware/resumableRequests.js';

jest.setTimeout(10000);

const power_user = { recover_replies: true };
jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ power_user }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({ uuidv4: () => crypto.randomUUID() }));

const networkFetch = global.fetch;
/** @type {{url: string, id: string|undefined}[]} */
let requests;
let base;
let server;
let sockets;
/** What the route was given, and whether it was told to stop */
let route;
/** Answers requests in place of the server while set */
let outage;

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
Object.assign(global, { window: new EventTarget(), document: page });
global.fetch = async (url, init) => {
    requests.push({ url, id: init.headers['X-Resumable-Request'] });
    return outage ? outage() : networkFetch(base + url, init);
};

const { fetchGeneration, isReplyRecoveryEnabled, overrideReplyRecovery, trackRequest } = await import('../public/scripts/resumable-fetch.js');

const unreachable = () => Promise.reject(new TypeError('Failed to fetch'));
const cut = () => sockets.forEach(socket => socket.destroy());
const generate = (signal) => fetchGeneration('/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal });
const countOf = (url) => requests.filter(request => request.url === url).length;

async function until(condition, message) {
    for (const deadline = Date.now() + 4500; Date.now() < deadline;) {
        if (condition()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error(`Timed out: ${message}`);
}

/** Starts a generation and receives the first part of the reply. */
async function startReply(signal) {
    const pending = generate(signal);
    await until(() => route, 'the route was not called');
    route.response.write('one ');
    const reader = (await pending).body.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toBe('one ');
    return {
        reader,
        rest: async () => {
            let result = '';
            for (; ;) {
                const { done, value } = await reader.read();
                if (done) return result;
                result += new TextDecoder().decode(value);
            }
        },
    };
}

beforeEach(async () => {
    requests = [];
    route = null;
    outage = null;
    sockets = new Set();
    power_user.recover_replies = true;
    overrideReplyRecovery(null);
    jest.spyOn(console, 'info').mockImplementation(() => { });

    const routes = express.Router();
    routes.post('/generate', (request, response) => {
        route = { response, stopped: false };
        const current = route;
        request.socket.on('close', () => { current.stopped = true; });
    });
    const app = express();
    app.use(express.json());
    app.use(resumableRequests(routes));
    server = http.createServer(app).listen(0, '127.0.0.1');
    server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    jest.restoreAllMocks();
});

describe('fetchGeneration', () => {
    test('is an ordinary request when the user has not asked for recovery', async () => {
        power_user.recover_replies = false;
        const reply = await startReply();
        expect(requests).toEqual([{ url: '/generate', id: undefined }]);
        cut();
        expect(await reply.rest().catch(error => error.name)).toBe('TypeError');
        expect(requests).toHaveLength(1);
    });

    test('a page can override the setting without changing it', () => {
        power_user.recover_replies = false;
        overrideReplyRecovery(true);
        expect(isReplyRecoveryEnabled()).toBe(true);
        overrideReplyRecovery(null);
        expect(isReplyRecoveryEnabled()).toBe(false);
        expect(power_user.recover_replies).toBe(false);
    });

    test('an undisturbed reply takes one connection, and the server may forget it', async () => {
        const reply = await startReply();
        route.response.end('two');
        expect(await reply.rest()).toBe('two');
        expect(requests.map(request => request.url)).toEqual(['/generate', '/api/resumable/release']);
    });

    test('goes on after a lost connection without losing or repeating anything', async () => {
        const reply = await startReply();
        const { response } = route;
        cut();
        await until(() => countOf('/api/resumable/attach'), 'the rest was not asked for');
        response.write('zwei ü ');
        const { value } = await reply.reader.read();
        expect(new TextDecoder().decode(value)).toBe('zwei ü ');
        cut();
        response.end('three');
        expect(await reply.rest()).toBe('three');
        expect(countOf('/generate')).toBe(1);
        expect(route.stopped).toBe(false);
    });

    test('keeps asking while the server is out of reach', async () => {
        const reply = await startReply();
        outage = unreachable;
        cut();
        const rest = reply.rest();
        await until(() => countOf('/api/resumable/attach') > 1, 'there was no second attempt');
        outage = async () => new Response('Bad gateway', { status: 502 });
        await until(() => countOf('/api/resumable/attach') > 2, 'there was no third attempt');
        outage = null;
        route.response.end('two');
        window.dispatchEvent(new Event('online'));
        expect(await rest).toBe('two');
    });

    test('recovers a reply whose connection was lost before it began', async () => {
        const pending = generate();
        await until(() => route, 'the route was not called');
        cut();
        await until(() => countOf('/api/resumable/attach'), 'the reply was not asked for');
        route.response.status(201).end('all of it');
        const response = await pending;
        expect(response.status).toBe(201);
        expect(await response.text()).toBe('all of it');
    });

    test('gives up when the server no longer knows the reply', async () => {
        const reply = await startReply();
        outage = async (url) => new Response('Not Found', { status: 404 });
        cut();
        expect(await reply.rest().catch(error => error.name)).toBe('TypeError');
        expect(countOf('/api/resumable/attach')).toBe(1);
    });

    test('stopping the generation stops the server, and fails the way fetch does', async () => {
        const controller = new AbortController();
        const reply = await startReply(controller.signal);
        const rest = reply.rest().catch(error => error);
        controller.abort('Clicked stop button');
        expect(await rest).toBe('Clicked stop button');
        await until(() => route.stopped, 'the route was not stopped');
        expect(countOf('/api/resumable/attach')).toBe(0);
    });

    test('stopping works while the server is out of reach', async () => {
        const controller = new AbortController();
        const reply = await startReply(controller.signal);
        outage = unreachable;
        cut();
        const rest = reply.rest().catch(error => error);
        await until(() => countOf('/api/resumable/attach') > 1, 'there was no second attempt');
        controller.abort('Clicked stop button');
        expect(await rest).toBe('Clicked stop button');
    });

    test('an aborted signal sends nothing', async () => {
        expect(await generate(AbortSignal.abort('too late')).catch(error => error)).toBe('too late');
        expect(requests).toHaveLength(0);
    });

    test('leaving the page stops the generation, putting it to sleep does not', async () => {
        await startReply();
        window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
        expect(countOf('/api/resumable/release')).toBe(0);
        window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
        await until(() => route.stopped, 'the route was not stopped');
        expect(countOf('/api/resumable/release')).toBe(1);
        cut();
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(countOf('/api/resumable/attach')).toBe(0);
    });

    test('notices a connection that died quietly while the page was away', async () => {
        const reply = await startReply();
        // The server writes, but nothing arrives and nothing fails
        for (const socket of sockets) socket.write = () => true;
        route.response.write('two ');
        const rest = reply.rest();
        page.dispatchEvent(new Event('visibilitychange'));
        await until(() => countOf('/api/resumable/attach'), 'the dead connection was not left');
        route.response.end('three');
        expect(await rest).toBe('two three');
    });

    test('picks up the answer to an earlier request without asking again', async () => {
        const events = [];
        const follow = (resumeId) => {
            const { signal } = new AbortController();
            trackRequest(signal, { resumeId, onSend: (id) => events.push(['send', id]), onEnd: (id, isOver) => events.push(['end', id, isOver]) });
            return signal;
        };

        const first = await startReply(follow());
        const id = requests[0].id;
        outage = async () => new Response('Not Found', { status: 404 });
        cut();
        expect(await first.rest().catch(error => error.name)).toBe('TypeError');
        outage = null;
        route.response.end('two');

        power_user.recover_replies = false;
        expect(await (await generate(follow(id))).text()).toBe('one two');
        expect(countOf('/generate')).toBe(1);
        expect(events).toEqual([['send', id], ['end', id, false], ['send', id], ['end', id, true]]);
    });

    test('a server without support behaves as before', async () => {
        outage = async () => new Response('plain');
        const response = await generate();
        expect(await response.text()).toBe('plain');
        expect(requests).toHaveLength(1);
    });
});
