/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { droppedConnectionMessage, generationErrorBody } from '../src/generation-errors.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1'));
const upstream = jest.fn(async url => {
    throw Object.assign(new Error(`request to ${url} failed, reason: socket hang up`), { code: 'ECONNRESET' });
});
jest.unstable_mockModule('node-fetch', () => ({ default: upstream }));
jest.unstable_mockModule('../src/users.js', () => ({ getCookieSecret: () => 'synthetic-cookie' }));
const { SecretManager, SECRET_KEYS } = await import('../src/endpoints/secrets.js');

const KEY = 'synthetic-key';

describe('generationErrorBody', () => {
    test('keeps the reason where both generate clients read it', () => {
        const error = new Error('request to https://example.test/generate failed, reason: certificate has expired');
        const message = 'request to https://example.test failed, reason: certificate has expired';

        expect(generationErrorBody(error)).toEqual({ error: { message }, response: message });
    });

    test.each([
        ['the query', `https://example.test/v1/model:generate?key=${KEY}&alt=sse`],
        ['the path', `https://example.test/${KEY}/v1/generate`],
        ['the sign-in part', `https://user:${KEY}@example.test/v1/generate`],
        ['an unreadable address', `https://[${KEY}/v1/generate`],
    ])('leaves out a key in %s', (_, url) => {
        const error = new Error(`request to ${url} failed, reason: socket hang up`);

        expect(JSON.stringify(generationErrorBody(error))).not.toContain(KEY);
        expect(JSON.stringify(generationErrorBody(Object.assign(error, { code: 'ECONNRESET' })))).not.toContain(KEY);
    });

    test('falls back to a generic message when there is none', () => {
        expect(generationErrorBody({})).toEqual({
            error: { message: 'Unknown error occurred' },
            response: 'Unknown error occurred',
        });
    });
});

describe('droppedConnectionMessage', () => {
    test.each([
        ['ECONNRESET', 'request to https://example.test/v1/chat failed, reason: socket hang up', 'example.test', 'socket hang up'],
        ['ECONNRESET', 'request to http://127.0.0.1:5001/v1/completions failed, reason: read ECONNRESET', '127.0.0.1:5001', 'read ECONNRESET'],
        ['ERR_STREAM_PREMATURE_CLOSE', 'Invalid response body while trying to fetch https://example.test/v1/chat: Premature close', 'example.test', 'Premature close'],
        ['ECONNRESET', `request to https://example.test/v1/chat?key=${KEY} failed`, 'example.test', 'ECONNRESET'],
        ['EPIPE', `write failed: https://example.test/${KEY}/chat`, 'example.test', 'EPIPE'],
        ['ECONNRESET', 'request to https://example.test failed, reason: read ECONNRESET ::1:443', 'example.test', 'read ECONNRESET ::1:443'],
        ['EPIPE', '', 'the server', 'EPIPE'],
    ])('names the server and the reason for %s', (code, message, host, reason) => {
        expect(droppedConnectionMessage(Object.assign(new Error(message), { code })))
            .toBe(`The connection to ${host} dropped before the full reply arrived. Reason: ${reason}`);
    });

    test('leaves other errors alone', () => {
        expect(droppedConnectionMessage(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))).toBeNull();
        expect(droppedConnectionMessage(undefined)).toBeNull();
    });
});

describe('a generation request that gets no answer', () => {
    let directory;
    let server;
    let base;

    beforeAll(async () => {
        ['error', 'warn', 'info', 'debug'].forEach(method => jest.spyOn(console, method).mockImplementation(() => { }));
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'st-generation-error-'));
        const manager = new SecretManager({ root: directory });
        Object.values(SECRET_KEYS).forEach(key => manager.writeSecret(key, KEY, 'Synthetic'));
        const { default: express } = await import('express');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => { request.user = { directories: { root: directory }, profile: { handle: 'synthetic' } }; next(); });
        app.use('/chat', (await import('../src/endpoints/backends/chat-completions.js')).router);
        app.use('/text', (await import('../src/endpoints/backends/text-completions.js')).router);
        app.use('/kobold', (await import('../src/endpoints/backends/kobold.js')).router);
        app.use('/novelai', (await import('../src/endpoints/novelai.js')).router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(directory, { recursive: true });
        jest.restoreAllMocks();
    });

    test.each([
        ['chat', { chat_completion_source: 'openai' }],
        ['text', { api_type: 'generic' }],
    ])('%s keeps the reason and origin when a connection is refused', async (route, body) => {
        const url = `https://example.test/v1/chat?key=${KEY}`;
        const message = `request to ${url} failed, reason: connect ECONNREFUSED`;
        upstream.mockRejectedValueOnce(Object.assign(new Error(message), { code: 'ECONNREFUSED', url }));
        console.error.mockClear();
        const response = await fetch(`${base}/${route}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, messages: [], prompt: 'Hi', model: 'model', api_server: 'http://127.0.0.1:5001' }),
        });
        const result = await response.json();

        expect(result.error.message).toContain('https://example.test failed, reason: connect ECONNREFUSED');
        expect(JSON.stringify(result)).not.toContain(KEY);
        expect(console.error).toHaveBeenCalled();
        expect(console.error.mock.calls.flat().map(String).join(' ')).not.toContain(KEY);
    });

    const sources = ['openai', 'openrouter', 'claude', 'makersuite', 'ai21', 'mistralai', 'cohere', 'deepseek', 'xai', 'aimlapi', 'electronhub', 'chutes', 'minimax'];

    // The app only looks for an error in a streamed answer if its status is not OK
    test.each([
        ...sources.map(source => ['chat', source, { chat_completion_source: source, stream: true }]),
        ['text', 'generic', { api_type: 'generic', stream: true }],
        ['kobold', 'classic', { streaming: true }],
        ['novelai', 'kayra', { streaming: true }],
    ])('%s %s: answers with an error status, the reason and no key', async (route, _, body) => {
        const response = await fetch(`${base}/${route}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi' }], prompt: 'Hi', input: 'Hi', model: 'model', api_server: 'http://127.0.0.1:5001', ...body }),
        });
        const text = await response.text();

        expect(response.ok).toBe(false);
        expect(JSON.parse(text).error.message).toMatch(/^The connection to \S+ dropped before the full reply arrived\. Reason: socket hang up$/);
        expect(text).not.toContain(KEY);
    });
});
