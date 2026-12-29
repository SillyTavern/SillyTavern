import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

// Each test imports an endpoint module again, which takes several seconds while the other test files run
jest.setTimeout(20000);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-nanogpt-'));
const ENV_KEY = 'SILLYTAVERN_NANOGPT_USEDIRECTAPI';
const WEBSITE = 'https://nano-gpt.com';
const DIRECT = 'https://api.nano-gpt.com';

const fetchMock = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../src/transformers.js', () => ({ getPipeline: jest.fn() }));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({
    readSecret: jest.fn(() => 'test-key'),
    SECRET_KEYS: { NANOGPT: 'api_key_nanogpt' },
    SECRETS_FILE: 'secrets.json',
    allowKeysExposure: false,
    writeSecret: jest.fn(),
}));

/**
 * Writes a config file and points the server config at it. Must run after jest.resetModules().
 * @param {string|undefined} value 'true' / 'false', or undefined to leave the key missing
 */
async function applyConfig(value) {
    const file = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(file, value === undefined ? 'other: 1\n' : `nanogpt:\n  useDirectApi: ${value}\n`);
    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(file);
}

const jsonResponse = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() });

/**
 * Loads fresh modules with the given config value and serves a router.
 * @param {string|undefined} envValue Value of `nanogpt.useDirectApi` in the YAML config, or undefined to leave the key missing
 * @param {string} modulePath Router module
 * @param {string} mountPath Mount path
 * @param {string} [exportName] Router export name
 */
async function serve(envValue, modulePath, mountPath, exportName = 'router') {
    jest.resetModules();
    await applyConfig(envValue);
    const { default: express } = await import('express');
    const mod = await import(modulePath);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { directories: {} }; next(); });
    app.use(mountPath, mod[exportName]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}${mountPath}` };
}

const servers = [];
async function start(...args) {
    const s = await serve(...args);
    servers.push(s.server);
    return s.base;
}
// Real HTTP to the local test server must not hit the mocked fetch.
const post = (url, body = {}) => global.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('NanoGPT host selection', () => {
    const originalEnv = process.env[ENV_KEY];
    afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    beforeEach(() => {
        fetchMock.mockReset();
        delete process.env[ENV_KEY];
    });
    afterEach(async () => {
        await Promise.all(servers.splice(0).map(s => new Promise(resolve => s.close(resolve))));
        if (originalEnv === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = originalEnv;
    });

    test.each([
        ['missing', undefined, WEBSITE],
        ['false', 'false', WEBSITE],
        ['true', 'true', DIRECT],
    ])('NANOGPT_HOST with %s config', async (_name, value, expected) => {
        jest.resetModules();
        await applyConfig(value);
        const { NANOGPT_HOST } = await import('../src/nanogpt-host.js');
        expect(NANOGPT_HOST).toBe(expected);
    });

    describe.each([
        ['website host', 'false', WEBSITE],
        ['direct host', 'true', DIRECT],
    ])('%s', (_name, value, host) => {
        test('balance and subscription usage', async () => {
            fetchMock.mockImplementation(async () => jsonResponse({ usd_balance: 1, nano_balance: 2, active: false }));
            const base = await start(value, '../src/endpoints/nanogpt.js', '/nanogpt');
            expect((await post(`${base}/credits`)).status).toBe(200);
            const calls = fetchMock.mock.calls;
            expect(calls.map(c => c[0])).toEqual([`${host}/api/check-balance`, `${host}/api/subscription/v1/usage`]);
            expect(calls[0][1]).toEqual({ method: 'POST', headers: { 'Accept': 'application/json', 'x-api-key': 'test-key' } });
        });

        test('model providers', async () => {
            fetchMock.mockResolvedValue(jsonResponse({ supportsProviderSelection: true, providers: [] }));
            const base = await start(value, '../src/endpoints/nanogpt.js', '/nanogpt');
            expect((await post(`${base}/models/providers`, { model: 'a/b' })).status).toBe(200);
            expect(fetchMock).toHaveBeenCalledWith(`${host}/api/models/a%2Fb/providers`, { method: 'GET', headers: { 'Accept': 'application/json' } });
        });

        test('embedding models', async () => {
            fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
            const base = await start(value, '../src/endpoints/openai.js', '/openai');
            expect((await post(`${base}/nanogpt/models/embedding`)).status).toBe(200);
            expect(fetchMock.mock.calls[0][0]).toBe(`${host}/api/v1/embedding-models`);
            expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
        });

        test('detailed model discovery', async () => {
            fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
            const base = await start(value, '../src/endpoints/backends/chat-completions.js', '/cc');
            expect((await post(`${base}/multimodal-models/nanogpt`)).status).toBe(200);
            expect(fetchMock).toHaveBeenCalledWith(`${host}/api/v1/models?detailed=true`);
        });

        test('chat status (model discovery)', async () => {
            fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
            const base = await start(value, '../src/endpoints/backends/chat-completions.js', '/cc');
            expect((await post(`${base}/status`, { chat_completion_source: 'nanogpt' })).status).toBe(200);
            expect(String(fetchMock.mock.calls[0][0])).toBe(`${host}/api/v1/models?detailed=true`);
            expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
        });

        test('chat generation', async () => {
            fetchMock.mockResolvedValue(jsonResponse({ choices: [{ message: { content: 'hi' } }] }));
            const base = await start(value, '../src/endpoints/backends/chat-completions.js', '/cc');
            const messages = [{ role: 'user', content: 'hello' }];
            const res = await post(`${base}/generate`, { chat_completion_source: 'nanogpt', model: 'm', stream: false, messages });
            expect(res.status).toBe(200);
            expect(fetchMock.mock.calls[0][0]).toBe(`${host}/api/v1/chat/completions`);
            expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
            const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
            expect(sent.model).toBe('m');
            expect(sent.messages).toEqual(messages);
        });

        test('caption image', async () => {
            fetchMock.mockResolvedValue(jsonResponse({ choices: [{ message: { content: 'a cat' } }] }));
            const base = await start(value, '../src/endpoints/openai.js', '/openai');
            const res = await post(`${base}/caption-image`, { api: 'nanogpt', model: 'm', prompt: 'describe', image: 'data:image/png;base64,AAAA' });
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ caption: 'a cat' });
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe(`${host}/api/v1/chat/completions`);
            expect(init.headers.Authorization).toBe('Bearer test-key');
            expect(JSON.parse(init.body).messages.at(-1).content).toEqual([
                { type: 'text', text: 'describe' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
            ]);
        });

        test('legacy image models and generation', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse({ models: { image: { m1: { model: 'm1', name: 'Model 1' } } } }))
                .mockResolvedValueOnce(jsonResponse({ data: [{ b64_json: 'QUJD' }] }));
            const base = await start(value, '../src/endpoints/stable-diffusion.js', '/sd', 'router');
            const models = await post(`${base}/nanogpt/models`);
            expect(models.status).toBe(200);
            expect(await models.json()).toEqual([{ value: 'm1', text: 'Model 1' }]);
            const generated = await post(`${base}/nanogpt/generate`, { prompt: 'cat' });
            expect(generated.status).toBe(200);
            expect(await generated.json()).toEqual({ image: 'QUJD' });
            expect(fetchMock.mock.calls[0][0]).toBe(`${host}/api/models`);
            expect(fetchMock.mock.calls[1][0]).toBe(`${host}/api/generate-image`);
            expect(fetchMock.mock.calls[1][1]).toEqual({
                method: 'POST',
                body: JSON.stringify({ prompt: 'cat' }),
                headers: { 'x-api-key': 'test-key', 'Content-Type': 'application/json' },
            });
        });

        test('embedding vectors', async () => {
            fetchMock.mockResolvedValue(jsonResponse({ data: [{ embedding: [1], index: 0 }] }));
            jest.resetModules();
            await applyConfig(value);
            const { getOpenAIVector } = await import('../src/vectors/openai-vectors.js');
            expect(await getOpenAIVector('text', 'nanogpt', {})).toEqual([1]);
            expect(fetchMock.mock.calls[0][0]).toBe(`${host}/api/v1/embeddings`);
            expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
        });
    });
});
