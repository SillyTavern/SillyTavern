import { Readable } from 'node:stream';
import { describe, expect, jest, test } from '@jest/globals';
import { createXialongRequest, generateXialong } from '../src/endpoints/novelai-xialong.js';

const sse = () => ({
    ok: true,
    headers: new Headers({ 'content-type': 'text/event-stream; charset=utf-8' }),
    body: Readable.from([
        ': heartbeat\r\ndata: {"choices":[{"text":"Hel',
        'lo"}]}\r\n\r\ndata: {"choices":[{"text":" world"}]}\n\ndata: [DONE]\n\n',
    ]),
});

function response() {
    return {
        headersSent: false,
        status: jest.fn(function () { return this; }),
        type: jest.fn(function () { return this; }),
        write: jest.fn(function () { this.headersSent = true; return true; }),
        json: jest.fn(),
        end: jest.fn(),
    };
}

describe('NovelAI Xialong', () => {
    test('uses a string prompt and stops rather than legacy token IDs', () => {
        const data = createXialongRequest({ input: 'A scene', max_length: 250, temperature: 0, top_p: 1,
            stop: ['User:', '', 'User:', 'Other:', 'X:', 'Y:', 'Z:'], bad_words_ids: [[2]], repetition_penalty: 4 });
        expect(data).toEqual({ model: 'xialong-v1', prompt: 'A scene', stream: true, max_tokens: 250,
            temperature: 0, top_p: 1, stop: ['User:', 'Other:', 'X:', 'Y:'] });
    });

    test('streams split upstream frames as existing NovelAI token events', async () => {
        const fetch = jest.fn(async () => sse());
        const res = response();
        const signal = new AbortController().signal;
        await generateXialong({ input: 'A scene', streaming: true }, 'mock-key', res, signal, fetch);
        expect(fetch).toHaveBeenCalledWith('https://text.novelai.net/oa/v1/completions', expect.objectContaining({
            method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer mock-key' }), signal,
        }));
        expect(res.type).toHaveBeenCalledTimes(1);
        expect(res.write.mock.calls).toEqual([
            ['data: {"token":"Hello"}\n\n'], ['data: {"token":" world"}\n\n'],
        ]);
        expect(res.end).toHaveBeenCalled();
    });

    test('collects upstream SSE when SillyTavern requests one JSON result', async () => {
        const res = response();
        await generateXialong({ input: 'A scene' }, 'mock-key', res, undefined, async () => sse());
        expect(res.json).toHaveBeenCalledWith({ output: 'Hello world' });
    });

    test('accepts an upstream JSON completion', async () => {
        const res = response();
        await generateXialong({ input: 'A scene' }, 'mock-key', res, undefined, async () => ({
            ok: true, headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ choices: [{ text: 'Completed' }] }),
        }));
        expect(res.json).toHaveBeenCalledWith({ output: 'Completed' });
    });

    test('reports an Opus entitlement error without changing the key', async () => {
        const res = response();
        await generateXialong({ input: 'A scene' }, 'mock-key', res, undefined, async () => ({
            ok: false, status: 403, json: async () => ({}),
        }));
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({ error: { message: 'Xialong requires NovelAI Opus.' } });
    });
});

describe('NovelAI generate route', () => {
    test('sends Xialong to the text completion path and preserves Erato routing', async () => {
        const upstream = jest.fn(async url => url.includes('/oa/v1/completions')
            ? sse() : { ok: true, json: async () => ({ output: 'Original format' }) });
        jest.unstable_mockModule('node-fetch', () => ({ default: upstream }));
        jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({
            readSecret: () => 'mock-key', SECRET_KEYS: { NOVEL: 'novel' },
        }));
        jest.unstable_mockModule('../src/util.js', () => ({
            extractFileFromZipBuffer: jest.fn(), forwardFetchResponse: jest.fn(), readAllChunks: jest.fn(),
        }));

        const { default: express } = await import('express');
        const { router } = await import('../src/endpoints/novelai.js');
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => { req.user = { directories: {} }; next(); });
        app.use('/api/novelai', router);
        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise(resolve => server.once('listening', resolve));
            const url = 'http://127.0.0.1:' + server.address().port + '/api/novelai/generate';
            for (const [model, output] of [['xialong-v1', 'Hello world'], ['llama-3-erato-v1', 'Original format']]) {
                const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ model, input: 'A scene' }) });
                expect(res.status).toBe(200);
                expect(await res.json()).toEqual({ output });
            }
            expect(upstream.mock.calls.map(call => call[0])).toEqual([
                'https://text.novelai.net/oa/v1/completions', 'https://text.novelai.net/ai/generate',
            ]);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});
