/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setConfigFilePath } from '../src/util.js';
import { Readable } from 'node:stream';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1'));
const upstream = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: upstream }));
jest.unstable_mockModule('../src/users.js', () => ({ getCookieSecret: () => 'synthetic-cookie' }));
const { SecretManager, SECRET_KEYS } = await import('../src/endpoints/secrets.js');
const { CHAT_COMPLETION_SOURCES } = await import('../src/constants.js');
const { resolveCustomAuth } = await import('../src/custom-auth.js');

const endpoint = 'https://provider.test/tenant/v1';
let directory;
let manager;
let selectedId;
let customId;
let server;
let base;
const envelope = credential => ({ version: 1, auth: { mode: 'bearer', required: true }, credential });
const reference = () => ({ mode: 'reference', key: SECRET_KEYS.OPENAI, id: selectedId, endpoint });
const providers = [
    { source: CHAT_COMPLETION_SOURCES.DEEPSEEK, key: SECRET_KEYS.DEEPSEEK, secret: 'synthetic-deepseek', url: 'https://api.deepseek.com/beta/chat/completions', marker: body => body.thinking !== undefined },
    { source: CHAT_COMPLETION_SOURCES.XAI, key: SECRET_KEYS.XAI, secret: 'synthetic-xai', url: 'https://api.x.ai/v1/chat/completions', marker: body => body.max_completion_tokens === 50 },
    { source: CHAT_COMPLETION_SOURCES.AIMLAPI, key: SECRET_KEYS.AIMLAPI, secret: 'synthetic-aimlapi', url: 'https://api.aimlapi.com/v1/chat/completions', marker: body => body.n === 2 },
    { source: CHAT_COMPLETION_SOURCES.ELECTRONHUB, key: SECRET_KEYS.ELECTRONHUB, secret: 'synthetic-electronhub', url: 'https://api.electronhub.ai/v1/chat/completions', marker: body => body.top_k === 4 },
    { source: CHAT_COMPLETION_SOURCES.CHUTES, key: SECRET_KEYS.CHUTES, secret: 'synthetic-chutes', url: 'https://llm.chutes.ai/v1/chat/completions', marker: body => body.min_p === 0.1 },
    { source: CHAT_COMPLETION_SOURCES.MINIMAX, key: SECRET_KEYS.MINIMAX, secret: 'synthetic-minimax', url: 'https://api.minimax.io/v1/chat/completions', marker: body => body.max_tokens === 100 },
];
const post = async (route, body) => fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'st-custom-auth-'));
    manager = new SecretManager({ root: directory });
    selectedId = manager.writeSecret(SECRET_KEYS.OPENAI, 'synthetic-selected', 'Selected');
    manager.writeSecret(SECRET_KEYS.OPENAI, 'synthetic-ambient', 'Ambient');
    customId = manager.writeSecret(SECRET_KEYS.CUSTOM, 'synthetic-custom', 'Custom');
    for (const provider of providers) {
        manager.writeSecret(provider.key, provider.secret, provider.source);
    }
    const { default: express } = await import('express');
    const { router: chat } = await import('../src/endpoints/backends/chat-completions.js');
    const { router: caption } = await import('../src/endpoints/openai.js');
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = { directories: { root: directory }, profile: { name: 'Synthetic' } }; next(); });
    app.use('/chat', chat);
    app.use('/openai', caption);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (directory) fs.rmSync(directory, { recursive: true });
});
beforeEach(() => {
    upstream.mockReset();
    upstream.mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: 'model' }], choices: [{ message: { content: 'Synthetic result' } }] }) });
});

describe('exact per-account Custom credentials', () => {
    test('non-activating writes preserve the category active key', () => {
        const activeBefore = manager.getSecretState()[SECRET_KEYS.CUSTOM].find(item => item.active).id;
        const id = manager.writeSecret(SECRET_KEYS.CUSTOM, 'synthetic-new', 'New', { activate: false });
        expect(manager.getSecretState()[SECRET_KEYS.CUSTOM].find(item => item.active).id).toBe(activeBefore);
        expect(manager.getSecretState()[SECRET_KEYS.CUSTOM].find(item => item.id === id).active).toBe(false);
    });
    test('exact references never use the active native or Custom key', () => {
        const resolved = resolveCustomAuth({ root: directory }, { custom_url: endpoint, custom_auth: envelope(reference()) });
        expect(resolved.headers.Authorization === 'Bearer synthetic-selected').toBe(true);
        expect(resolved.redirect).toBe('error');
    });
    test.each([
        { mode: 'unbound' },
        { mode: 'none' },
        { mode: 'reference', key: 'vertexai_service_account_json', id: 'id', endpoint },
        { mode: 'reference', key: SECRET_KEYS.OPENAI, id: 'deleted', endpoint },
        { mode: 'reference', key: SECRET_KEYS.OPENAI, id: 'id', endpoint: 'https://provider.test/other/v1' },
    ])('invalid binding fails before upstream: $mode $key', async credential => {
        for (const route of ['/chat/status', '/chat/generate', '/openai/caption-image']) {
            const response = await post(route, { api: 'custom', chat_completion_source: 'custom', custom_url: endpoint, server_url: endpoint, custom_auth: envelope(credential), messages: [], model: 'model' });
            expect(response.status).toBe(400);
            expect((await response.json()).error.code).toBe('CUSTOM_AUTH');
        }
        expect(upstream).not.toHaveBeenCalled();
    });
    test.each(['/chat/status', '/chat/generate', '/openai/caption-image'])('actual route %s sends the exact chosen credential and strips local metadata', async route => {
        const response = await post(route, { api: 'custom', chat_completion_source: 'custom', custom_url: endpoint, server_url: endpoint, custom_auth: envelope(reference()), messages: [{ role: 'user', content: 'Synthetic' }], model: 'model', custom_include_headers: 'X-Marker: profile-a', custom_include_body: 'marker: profile-a\ntop_k: 9', custom_exclude_body: '[top_k]' });
        expect(response.status).toBe(200);
        expect(upstream).toHaveBeenCalledTimes(1);
        const [url, options] = upstream.mock.calls[0];
        expect(String(url)).toBe(`${endpoint}${route.endsWith('status') ? '/models' : '/chat/completions'}`);
        expect(options.headers.Authorization === 'Bearer synthetic-selected').toBe(true);
        expect(options.headers['X-Marker']).toBe('profile-a');
        expect(options.redirect).toBe('error');
        const body = options.body ? JSON.parse(options.body) : {};
        expect(body.marker).toBe(route.endsWith('status') ? undefined : 'profile-a');
        expect(body.top_k).toBeUndefined();
        expect(body.custom_auth).toBeUndefined();
        expect(body.secret_id).toBeUndefined();
        const text = await response.text();
        expect(text.includes('synthetic-selected')).toBe(false);
    });
    test('explicit optional no-key omits Authorization', async () => {
        const response = await post('/chat/status', { chat_completion_source: 'custom', custom_url: endpoint, custom_auth: { version: 1, auth: { mode: 'bearer', required: false }, credential: { mode: 'none' } } });
        expect(response.status).toBe(200);
        expect(upstream.mock.calls[0][1].headers.Authorization).toBeUndefined();
    });
    test.each([
        { auth: { mode: 'none' }, credential: { mode: 'legacy-custom', id: null } },
        { auth: { mode: 'none' }, credential: { mode: 'legacy-custom', id: 'captured' } },
        { auth: { mode: 'none' }, credential: { mode: 'reference', key: SECRET_KEYS.OPENAI, id: 'captured', endpoint } },
        { auth: { mode: 'bearer', required: true }, credential: { mode: 'legacy-custom', id: null } },
        { auth: { mode: 'bearer', required: true }, credential: { mode: 'none' } },
    ])('contradictory policy fails at every route: %j', async tuple => {
        for (const route of ['/chat/status', '/chat/generate', '/openai/caption-image']) {
            const response = await post(route, { api: 'custom', chat_completion_source: 'custom', custom_url: endpoint, server_url: endpoint, custom_auth: { version: 1, ...tuple }, messages: [] });
            expect(response.status).toBe(400);
        }
        expect(upstream).not.toHaveBeenCalled();
    });
    test('legacy captured null is keyless and a captured ID remains exact', () => {
        const keyless = resolveCustomAuth({ root: directory }, { custom_url: endpoint, custom_auth: { version: 1, auth: { mode: 'bearer', required: false }, credential: { mode: 'legacy-custom', id: null } } });
        expect(keyless.headers).toEqual({});
        const captured = resolveCustomAuth({ root: directory }, { custom_url: endpoint, custom_auth: { version: 1, auth: { mode: 'bearer', required: false }, credential: { mode: 'legacy-custom', id: customId } } });
        expect(captured.headers.Authorization === 'Bearer synthetic-custom').toBe(true);
        expect(resolveCustomAuth({ root: directory }, { custom_url: endpoint })).toBeUndefined();
    });
    test.each([
        { custom_include_headers: 'Authorization: conflict' },
        { custom_include_headers: '- authorization: conflict' },
        { custom_include_body: 'bad: [syntax' },
        { custom_exclude_body: '[bad' },
        { custom_include_body: 'custom_auth: {}' },
    ])('managed configuration errors fail locally: %j', async fields => {
        const response = await post('/chat/generate', { ...fields, chat_completion_source: 'custom', custom_url: endpoint, custom_auth: envelope(reference()), messages: [] });
        expect(response.status).toBe(400);
        expect(upstream).not.toHaveBeenCalled();
    });
    test('credential-bearing requests refuse redirects', async () => {
        upstream.mockImplementation(async (url, options) => {
            if (options.redirect === 'error') throw new Error('Redirect refused');
            return { ok: true, json: async () => ({}) };
        });
        const response = await post('/chat/generate', { chat_completion_source: 'custom', custom_url: endpoint, custom_auth: envelope(reference()), messages: [] });
        expect(response.status).toBe(502);
        expect(upstream).toHaveBeenCalledTimes(1);
        expect(upstream.mock.calls[0][1].redirect).toBe('error');
    });
});

// The list lives in a module without imports so the client can share it, which means nothing derives it.
// This keeps it honest: adding a keyed Chat Completion source without listing it here fails.
test('eligible keys cover every Chat Completion source that has a key category', async () => {
    const { CHAT_COMPLETION_SOURCES } = await import('../src/constants.js');
    const { CUSTOM_CREDENTIAL_KEYS } = await import('../public/scripts/custom-connection.js');
    const categories = new Set(Object.values(SECRET_KEYS));
    const expected = Object.values(CHAT_COMPLETION_SOURCES).map(source => `api_key_${source}`).filter(key => categories.has(key));
    expect([...CUSTOM_CREDENTIAL_KEYS].sort()).toEqual(expected.sort());
});

test('a resolved key is removed from logged text and objects, other values pass through', async () => {
    const { redactCustomKey } = await import('../src/custom-auth.js');
    const auth = { key: 'synthetic-selected' };
    expect(redactCustomKey(auth, 'Incorrect API key provided: synthetic-selected.')).toBe('Incorrect API key provided: [redacted key].');
    expect(redactCustomKey(auth, { error: { message: 'bad key synthetic-selected' }, n: 1 })).toEqual({ error: { message: 'bad key [redacted key]' }, n: 1 });
    const body = { model: 'm' };
    expect(redactCustomKey(auth, body)).toBe(body);
    expect(redactCustomKey(undefined, 'synthetic-selected')).toBe('synthetic-selected');
    expect(redactCustomKey({ key: '' }, 'text')).toBe('text');
});

test('header authentication sends the bare key under the provider header and reserves that header', () => {
    const auth = { mode: 'header', name: 'x-api-key', required: true };
    const body = { custom_url: endpoint, custom_auth: { version: 1, auth, credential: reference() } };
    const resolved = resolveCustomAuth({ root: directory }, body);
    expect(resolved.headers).toEqual({ 'x-api-key': 'synthetic-selected' });
    expect(resolved.redirect).toBe('error');
    expect(() => resolveCustomAuth({ root: directory }, { ...body, custom_include_headers: 'X-Api-Key: other' })).toThrow('reserved');
    expect(() => resolveCustomAuth({ root: directory }, { ...body, custom_auth: { version: 1, auth, credential: { mode: 'none' } } })).toThrow();
    expect(() => resolveCustomAuth({ root: directory }, { ...body, custom_auth: { version: 1, auth: { ...auth, name: 'Cookie' }, credential: reference() } })).toThrow('plain header name');
    const optional = { mode: 'header', name: 'api-key', required: false };
    expect(resolveCustomAuth({ root: directory }, { custom_url: endpoint, custom_auth: { version: 1, auth: optional, credential: { mode: 'none' } } }).headers).toEqual({});
});

test('a key echoed by a failing upstream never reaches the client or the log, streaming or not', async () => {
    const echoed = 'Incorrect API key provided: synthetic-selected. Check your key.';
    const body = { chat_completion_source: 'custom', custom_url: endpoint, custom_auth: envelope(reference()), messages: [{ role: 'user', content: 'Hi' }], model: 'model' };
    const logged = [];
    const spies = ['warn', 'error', 'info', 'debug', 'log'].map(level => jest.spyOn(console, level).mockImplementation((...args) => { logged.push(args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')); }));
    try {
        for (const stream of [true, false]) {
            upstream.mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized', text: async () => echoed, json: async () => ({ error: { message: echoed } }) });
            const text = await (await post('/chat/generate', { ...body, stream })).text();
            expect(text).not.toContain('synthetic-selected');
            // Only the streaming path passes the upstream text on; the other one answers with the status text.
            expect(text.includes('[redacted key]')).toBe(stream);
        }
        upstream.mockRejectedValue(new Error('request to https://provider.test/?key=synthetic-selected failed'));
        const failed = await (await post('/chat/generate', { ...body, stream: true })).text();
        expect(failed).not.toContain('synthetic-selected');
    } finally {
        for (const spy of spies) spy.mockRestore();
    }
    expect(logged.join('\n')).not.toContain('synthetic-selected');
    expect(logged.join('\n')).toContain('[redacted key]');
});


describe('OpenAI-compatible provider senders', () => {
    const requestBody = provider => ({
        chat_completion_source: provider.source,
        messages: [{ role: 'user', content: 'Synthetic' }],
        model: 'model',
        temperature: 0.5,
        max_tokens: 100,
        max_completion_tokens: 50,
        top_p: 0.9,
        top_k: 4,
        min_p: 0.1,
        seed: 7,
        n: 2,
        stream: false,
    });

    test.each(providers)('$source sends one transport request', async provider => {
        const response = await post('/chat/generate', requestBody(provider));
        expect(response.status).toBe(200);
        expect(upstream).toHaveBeenCalledTimes(1);
        const [url, options] = upstream.mock.calls[0];
        expect(String(url)).toBe(provider.url);
        expect(options.headers.Authorization).toBe(`Bearer ${provider.secret}`);
        const body = JSON.parse(options.body);
        expect(body.model).toBe('model');
        expect(body.stream).toBe(false);
        expect(body.temperature).toBe(0.5);
        expect(body.messages.some(message => message.content === 'Synthetic')).toBe(true);
        expect(provider.marker(body)).toBe(true);
    });

    test.each(providers)('$source maps an upstream error', async provider => {
        upstream.mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Synthetic', text: async () => '{"error":{"message":"bad"}}' });
        const response = await post('/chat/generate', requestBody(provider));
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: { message: 'bad' } });
    });

    test('deepseek removes an empty required array', async () => {
        const provider = providers.find(item => item.source === CHAT_COMPLETION_SOURCES.DEEPSEEK);
        const tools = [{ type: 'function', function: { name: 'f', parameters: { type: 'object', required: [] } } }];
        const response = await post('/chat/generate', { ...requestBody(provider), tools });
        expect(response.status).toBe(200);
        const body = JSON.parse(upstream.mock.calls[0][1].body);
        expect(body.tools[0].function.parameters.required).toBeUndefined();
    });

    test('electronhub carries the web search flag', async () => {
        const provider = providers.find(item => item.source === CHAT_COMPLETION_SOURCES.ELECTRONHUB);
        const response = await post('/chat/generate', { ...requestBody(provider), enable_web_search: true });
        expect(response.status).toBe(200);
        const body = JSON.parse(upstream.mock.calls[0][1].body);
        expect(body.web_search).toBe(true);
    });

    test('minimax clamps M2-her max tokens', async () => {
        const provider = providers.find(item => item.source === CHAT_COMPLETION_SOURCES.MINIMAX);
        const response = await post('/chat/generate', { ...requestBody(provider), model: 'M2-her', max_tokens: 3000 });
        expect(response.status).toBe(200);
        const body = JSON.parse(upstream.mock.calls[0][1].body);
        expect(body.max_tokens).toBe(2048);
    });

    test.each(providers)('$source forwards a stream', async provider => {
        upstream.mockResolvedValueOnce({ ok: true, status: 200, statusText: 'OK' });
        const response = await post('/chat/generate', { ...requestBody(provider), stream: true });
        expect(response.status).toBe(200);
        expect(upstream).toHaveBeenCalledTimes(1);
        const body = JSON.parse(upstream.mock.calls[0][1].body);
        expect(body.stream).toBe(true);
    });
});
