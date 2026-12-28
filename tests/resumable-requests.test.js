import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { once } from 'node:events';
import http from 'node:http';
import express from 'express';
import nodeFetch from 'node-fetch';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1'));
const { forwardFetchResponse } = await import('../src/util.js');
const { forwardRouteRejections, routeErrorMiddleware } = await import('../src/middleware/routeErrors.js');
const { resumableRequests, RESUMABLE_HEADER } = await import('../src/middleware/resumableRequests.js');

const ID = 'request-0000000000000001';
const OTHER_ID = 'request-0000000000000002';

/** A model that writes when the test tells it to. */
let model;
let modelServer;
let server;
let base;
let runs;

async function until(condition, message) {
    for (const deadline = Date.now() + 3000; Date.now() < deadline;) {
        if (condition()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error(`Timed out: ${message}`);
}

const listen = async (handler) => {
    const result = http.createServer(handler).listen(0, '127.0.0.1');
    await once(result, 'listening');
    return result;
};

const post = (path, body = {}, { user = 'wolf', headers = {}, signal } = {}) => fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Test-User': user, ...headers },
    body: JSON.stringify(body),
    signal,
});
const generate = (options = {}, id = ID) => post('/generate', {}, { ...options, headers: { [RESUMABLE_HEADER]: id } });

/** Reads from a response until it has the given text. */
async function readUntil(reader, text) {
    const decoder = new TextDecoder();
    let result = '';
    while (!result.includes(text)) {
        const { done, value } = await reader.read();
        if (done) break;
        result += decoder.decode(value, { stream: true });
    }
    return result;
}

/** Starts a generation, receives the first part, and loses the connection. */
async function loseConnectionAfter(text) {
    const controller = new AbortController();
    const response = await generatePromise(controller.signal, text);
    const received = await readUntil(response.body.getReader(), text);
    controller.abort();
    await new Promise(resolve => setTimeout(resolve, 30));
    return received.length;
}

async function generatePromise(signal, text) {
    const pending = generate({ signal });
    await until(() => model, 'the model was not asked');
    model.response.write(text);
    return pending;
}

async function start(limits) {
    const routes = express.Router();
    // The same steps as the routes in src/endpoints/backends
    routes.post('/generate', async (request, response) => {
        runs++;
        const controller = new AbortController();
        request.socket.removeAllListeners('close');
        request.socket.on('close', () => controller.abort());
        try {
            const upstream = await nodeFetch(`http://127.0.0.1:${modelServer.address().port}`, { signal: controller.signal });
            await forwardFetchResponse(upstream, response);
        } catch (error) {
            if (!response.headersSent) response.status(502).send({ error: { message: error.name } });
        }
    });
    routes.post('/json', (_, response) => response.status(201).set('X-Extra', 'kept').json({ text: 'grüße' }));
    routes.post('/fails', async () => { throw new Error('synthetic'); });
    routes.post('/fails-halfway', async (_, response) => { response.write('half'); throw new Error('synthetic'); });

    const app = express();
    app.use(express.json());
    app.use((request, _, next) => {
        request.user = /** @type {any} */ ({ profile: { handle: request.get('X-Test-User') } });
        next();
    });
    app.use(resumableRequests(routes, limits));
    app.use((_, response) => response.status(404).send('no such route'));
    app.use(routeErrorMiddleware);
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
}

forwardRouteRejections();

beforeEach(async () => {
    model = null;
    runs = 0;
    modelServer = await listen((request, response) => {
        model = { response, gone: false };
        const current = model;
        response.on('close', () => { current.gone = !response.writableFinished; });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.flushHeaders();
    });
});

afterEach(async () => {
    for (const item of [server, modelServer]) {
        item.closeAllConnections();
        await new Promise(resolve => item.close(resolve));
    }
});

describe('resumable requests', () => {
    test('a request without the header ends with its connection, as before', async () => {
        await start();
        const controller = new AbortController();
        const pending = post('/generate', {}, { signal: controller.signal });
        await until(() => model, 'the model was not asked');
        model.response.write('one ');
        const response = await pending;
        expect(response.headers.get(RESUMABLE_HEADER)).toBeNull();
        controller.abort();
        await until(() => model.gone, 'the model was not stopped');
        expect(model.gone).toBe(true);
    });

    test('an undisturbed answer arrives unchanged', async () => {
        await start();
        const pending = generate();
        await until(() => model, 'the model was not asked');
        model.response.write('one ');
        const response = await pending;
        expect(response.status).toBe(200);
        expect(response.headers.get(RESUMABLE_HEADER)).toBe(ID);
        model.response.end('two');
        expect(await response.text()).toBe('one two');
    });

    test('status, headers and body of an ordinary answer arrive unchanged', async () => {
        await start();
        const response = await post('/json', {}, { headers: { [RESUMABLE_HEADER]: ID } });
        expect(response.status).toBe(201);
        expect(response.headers.get('X-Extra')).toBe('kept');
        expect(response.headers.get('Content-Type')).toContain('application/json');
        expect(await response.json()).toEqual({ text: 'grüße' });
    });

    test('the model finishes without the client, who picks up the rest', async () => {
        await start();
        const offset = await loseConnectionAfter('one ');
        expect(model.gone).toBe(false);
        model.response.end('two three');
        const rest = await post('/api/resumable/attach', { id: ID, offset });
        expect(rest.headers.get(RESUMABLE_HEADER)).toBe(ID);
        expect(await rest.text()).toBe('two three');
        expect(runs).toBe(1);
    });

    test('a client that comes back early gets the rest as it arrives', async () => {
        await start();
        const offset = await loseConnectionAfter('one ');
        model.response.write('two ');
        const reader = (await post('/api/resumable/attach', { id: ID, offset })).body.getReader();
        expect(await readUntil(reader, 'two ')).toBe('two ');
        model.response.end('three');
        expect(await readUntil(reader, 'three')).toBe('three');
    });

    test('an answer can be picked up before it has started', async () => {
        await start();
        const controller = new AbortController();
        const lost = generate({ signal: controller.signal }).catch(error => error.name);
        await until(() => model, 'the model was not asked');
        controller.abort();
        expect(await lost).toBe('AbortError');
        const pending = post('/api/resumable/attach', { id: ID, offset: 0 });
        model.response.end('all of it');
        expect(await (await pending).text()).toBe('all of it');
    });

    test('sending the same request again does not run it twice', async () => {
        await start();
        await loseConnectionAfter('one ');
        const again = await generate();
        model.response.end('two');
        expect(await again.text()).toBe('one two');
        expect(runs).toBe(1);
    });

    test('releasing a request stops the model', async () => {
        await start();
        await loseConnectionAfter('one ');
        expect((await post('/api/resumable/release', { id: ID })).status).toBe(204);
        await until(() => model.gone, 'the model was not stopped');
        expect((await post('/api/resumable/attach', { id: ID, offset: 0 })).status).toBe(404);
        expect(await (await post('/api/resumable/status', { id: ID })).json()).toEqual({ known: false });
    });

    test('the status tells how far the answer is', async () => {
        await start();
        await loseConnectionAfter('one ');
        expect(await (await post('/api/resumable/status', { id: ID })).json()).toEqual({ known: true, size: 4, ended: false });
    });

    test('the model is stopped when nobody comes back', async () => {
        await start({ unattended: 60 });
        await loseConnectionAfter('one ');
        await until(() => model.gone, 'the model was not stopped');
        expect((await post('/api/resumable/attach', { id: ID, offset: 4 })).status).toBe(404);
    });

    test('a finished answer is kept for a limited time', async () => {
        await start({ retention: 60 });
        const response = await post('/json', {}, { headers: { [RESUMABLE_HEADER]: ID } });
        await response.text();
        expect((await (await post('/api/resumable/status', { id: ID })).json()).known).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 120));
        expect((await (await post('/api/resumable/status', { id: ID })).json()).known).toBe(false);
    });

    test('the oldest finished answers make room for new ones', async () => {
        await start({ maxPerUser: 1 });
        await (await post('/json', {}, { headers: { [RESUMABLE_HEADER]: ID } })).text();
        await (await post('/json', {}, { headers: { [RESUMABLE_HEADER]: OTHER_ID } })).text();
        expect((await (await post('/api/resumable/status', { id: ID })).json()).known).toBe(false);
        expect((await (await post('/api/resumable/status', { id: OTHER_ID })).json()).known).toBe(true);
    });

    test('an answer that is too large is stopped', async () => {
        await start({ maxBytes: 6 });
        await loseConnectionAfter('one ');
        model.response.write('two three');
        await until(() => model.gone, 'the model was not stopped');
        expect((await (await post('/api/resumable/status', { id: ID })).json()).known).toBe(false);
    });

    test('other users cannot reach it', async () => {
        await start();
        await loseConnectionAfter('one ');
        expect((await post('/api/resumable/attach', { id: ID, offset: 0 }, { user: 'nyx' })).status).toBe(404);
        await post('/api/resumable/release', { id: ID }, { user: 'nyx' });
        expect(model.gone).toBe(false);
        expect((await (await post('/api/resumable/status', { id: ID })).json()).known).toBe(true);
    });

    test('refuses offsets that make no sense', async () => {
        await start();
        await loseConnectionAfter('one ');
        for (const offset of [-1, 1.5, '4', 100]) {
            expect((await post('/api/resumable/attach', { id: ID, offset })).ok).toBe(false);
        }
    });

    test('a failing route is answered by the app and leaves nothing behind', async () => {
        await start();
        const headers = { [RESUMABLE_HEADER]: ID };
        const failed = await post('/fails', {}, { headers });
        expect(failed.status).toBe(500);
        expect(failed.headers.get(RESUMABLE_HEADER)).toBeNull();
        expect((await post('/nowhere', {}, { headers })).status).toBe(404);
        expect((await (await post('/api/resumable/status', { id: ID })).json()).known).toBe(false);
    });

    test('an answer that broke off does not look complete', async () => {
        await start();
        const response = await post('/fails-halfway', {}, { headers: { [RESUMABLE_HEADER]: ID } });
        expect(await response.text().catch(error => error.name)).toBe('TypeError');
        expect((await post('/api/resumable/attach', { id: ID, offset: 4 })).status).toBe(404);
    });

    test('a malformed ID is ignored', async () => {
        await start();
        const response = await post('/json', {}, { headers: { [RESUMABLE_HEADER]: 'short' } });
        expect(response.status).toBe(201);
        expect(response.headers.get(RESUMABLE_HEADER)).toBeNull();
    });
});
