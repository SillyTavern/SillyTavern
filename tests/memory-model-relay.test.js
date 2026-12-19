import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1'));

/** @type {typeof import('../src/memory/model-relay.js')} */
let relayModule;
/** @type {typeof import('../src/memory/local-server.js').LocalHindsight} */
let LocalHindsight;
/** @type {typeof import('../src/endpoints/secrets.js')} */
let secrets;
let root;
let directories;
let provider;
let address;
/** Requests that the provider got */
let requests;
/** What it answers */
let answer;
let model;
let relay;

beforeAll(async () => {
    relayModule = await import('../src/memory/model-relay.js');
    ({ LocalHindsight } = await import('../src/memory/local-server.js'));
    secrets = await import('../src/endpoints/secrets.js');
});

beforeEach(async () => {
    for (const name of ['debug', 'info', 'log', 'warn', 'error']) {
        jest.spyOn(console, name).mockImplementation(() => { });
    }
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-relay-'));
    directories = /** @type {any} */ ({ root });
    requests = [];
    answer = { status: 200, body: { choices: [{ message: { content: '{"facts":[]}' }, finish_reason: 'stop' }], usage: { total_tokens: 7 } } };
    provider = http.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) {
            chunks.push(chunk);
        }
        requests.push({ url: request.url, key: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
        response.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer.body));
    });
    await new Promise(resolve => provider.listen(0, '127.0.0.1', () => resolve()));
    address = `http://127.0.0.1:${provider.address().port}`;
    relay = new relayModule.ModelRelay(directories, () => model);
});

afterEach(async () => {
    relay.stop();
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

const choose = (api, request) => { model = relayModule.parseModel({ profile: 'id', name: 'Test', api, request }); };

/** Asks in the same way as Hindsight. */
async function ask(changes = {}, password = undefined) {
    const connection = await relay.start();
    const response = await fetch(`${connection.url}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${password ?? connection.password}` },
        body: JSON.stringify({ model: 'sillytavern', temperature: 0.1, max_tokens: 500, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: 'Pick facts' }, { role: 'user', content: 'Hello' }], ...changes }),
    });
    return { status: response.status, body: await response.json() };
}

describe('the connection that Hindsight uses', () => {
    test('a Chat Completion request uses the saved key, which Hindsight never sees', async () => {
        const id = secrets.writeSecret(directories, secrets.SECRET_KEYS.CUSTOM, 'saved-key');
        choose('openai', { chat_completion_source: 'custom', custom_url: `${address}/v1`, model: 'my-model', secret_id: id, temperature: 1, max_tokens: 99, messages: [] });
        const { status, body } = await ask();
        expect(status).toBe(200);
        expect(body.choices[0].message.content).toBe('{"facts":[]}');
        expect(body.usage.total_tokens).toBe(7);
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ url: '/v1/chat/completions', key: 'Bearer saved-key', body: { model: 'my-model', temperature: 0.1, max_tokens: 500 } });
        expect(requests[0].body.messages.map(x => x.content)).toEqual(['Pick facts', 'Hello']);
        expect(JSON.stringify(body)).not.toContain('saved-key');
        expect(JSON.stringify(model)).not.toContain('saved-key');
    });

    test('the password of a proxy is read from the settings', async () => {
        fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ proxies: [{ name: 'Mine', url: `${address}/v1`, password: 'proxy-password' }] }));
        choose('openai', { chat_completion_source: 'openai', model: 'my-model', proxy: 'Mine', reverse_proxy: 'http://wrong.test', proxy_password: 'not kept', temperature: 1 });
        expect(JSON.stringify(model)).not.toContain('not kept');
        expect((await ask()).status).toBe(200);
        expect(requests[0].key).toBe('Bearer proxy-password');
        expect(requests[0].body.response_format).toEqual({ type: 'json_object' });

        fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ proxies: [] }));
        expect((await ask()).status).toBe(502);
        expect(relay.problem).toContain('Mine');
        expect(requests).toHaveLength(1);
    });

    test('a model only gets the parameters that it accepts', async () => {
        fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ proxies: [{ name: 'Mine', url: `${address}/v1`, password: 'x' }] }));
        choose('openai', { chat_completion_source: 'openai', model: 'my-model', proxy: 'Mine', max_completion_tokens: 99 });
        await ask();
        expect(requests[0].body.max_completion_tokens).toBe(500);
        expect(requests[0].body).not.toHaveProperty('max_tokens');
        expect(requests[0].body).not.toHaveProperty('temperature');
    });

    test('a Text Completion backend is asked on its route for chats', async () => {
        secrets.writeSecret(directories, secrets.SECRET_KEYS.LLAMACPP, 'local-key');
        choose('textgenerationwebui', { api_type: 'llamacpp', api_server: address });
        expect((await ask()).status).toBe(200);
        expect(requests[0]).toMatchObject({ url: '/v1/chat/completions', key: 'Bearer local-key', body: { max_tokens: 500, response_format: { type: 'json_object' } } });
    });

    test('JSON is taken out of the text around it', async () => {
        choose('openai', { chat_completion_source: 'custom', custom_url: `${address}/v1`, model: 'my-model' });
        answer.body.choices[0].message.content = 'Sure!\n```json\n{"facts":["a"]}\n```';
        expect((await ask()).body.choices[0].message.content).toBe('{"facts":["a"]}');
        expect((await ask({ response_format: undefined })).body.choices[0].message.content).toContain('Sure!');
    });
});

describe('trouble', () => {
    test('nobody else can use the connection', async () => {
        choose('textgenerationwebui', { api_type: 'llamacpp', api_server: address });
        expect((await ask({}, 'guessed')).status).toBe(401);
        expect((await ask({}, '')).status).toBe(401);
        expect(requests).toHaveLength(0);
    });

    test('an error is reported as one, and is gone after the next answer', async () => {
        const good = answer;
        for (const [api, request] of /** @type {[string, object][]} */ ([
            ['openai', { chat_completion_source: 'custom', custom_url: `${address}/v1`, model: 'my-model' }],
            ['textgenerationwebui', { api_type: 'llamacpp', api_server: address }],
        ])) {
            choose(api, request);
            answer = { status: 429, body: { error: { message: 'Too many requests' } } };
            expect((await ask()).status).toBe(502);
            expect(relay.problem).toMatch(/too many requests/i);
            answer = { status: 200, body: { choices: [{ message: { content: '' } }] } };
            expect((await ask()).status).toBe(502);
            answer = good;
            expect((await ask()).status).toBe(200);
            expect(relay.problem).toBe('');
        }
        model = null;
        expect((await ask()).status).toBe(400);
    });

    test('a connection that is not supported is not accepted', () => {
        expect(relayModule.parseModel({ profile: 'id', name: 'x', api: 'novel', request: {} })).toBeNull();
        expect(relayModule.parseModel({ profile: 'id', name: 'x', api: 'constructor', request: {} })).toBeNull();
        expect(relayModule.parseModel(null)).toBeNull();
    });

    test('a Hindsight that does not start says why, and is tried again', async () => {
        // Node.js instead of Python ends at once, because it does not know the arguments.
        for (const [python, expected] of [['', 'not installed'], [path.join(root, 'missing.exe'), 'can\'t be started'], [process.execPath, 'has ended']]) {
            const local = new LocalHindsight({ python, directory: path.join(root, 'memory'), cacheDirectory: path.join(root, 'cache'), relay });
            for (let i = 0; i < 2; i++) {
                expect(local.getConnection()).toBeNull();
                while (local.isStarting) {
                    await new Promise(resolve => setTimeout(resolve, 20));
                }
                expect(() => local.getConnection()).toThrow(expected);
            }
            local.getConnection();
            await local.stop();
            expect(local.isStarting).toBe(false);
        }
    });
});
