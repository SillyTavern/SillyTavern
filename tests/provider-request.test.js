/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(new URL('../default/config.yaml', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1'));
jest.unstable_mockModule('../src/users.js', () => ({ getCookieSecret: () => 'synthetic-cookie' }));
const { SecretManager, getHostSecretKey, HOST_SECRET_PREFIX } = await import('../src/endpoints/secrets.js');
const { router, parseProviderRequest, ProviderRequestError } = await import('../src/endpoints/provider-request.js');

const KEY = 'synthetic-provider-key';
let directory;
let provider;
let providerUrl;
let otherUrl;
let app;
let base;
const seen = [];

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const send = async body => fetch(`${base}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'st-provider-request-'));

    provider = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            seen.push({ url: req.url, method: req.method, headers: req.headers, body });
            if (req.url === '/audio') {
                res.setHeader('Content-Type', 'audio/wav');
                return res.end(Buffer.from('RIFFdata'));
            }
            if (req.url === '/denied') {
                res.statusCode = 401;
                return res.end(`bad key ${req.headers['x-api-key']}`);
            }
            if (req.url === '/moved') {
                res.statusCode = 302;
                res.setHeader('Location', `${otherUrl}/audio`);
                return res.end();
            }
            res.statusCode = 404;
            res.end();
        });
    });
    providerUrl = `http://127.0.0.1:${await listen(provider)}`;
    // The same server under another host name stands in for a second host.
    otherUrl = providerUrl.replace('127.0.0.1', 'localhost');

    new SecretManager({ root: directory }).writeSecret(getHostSecretKey(new URL(providerUrl).host), KEY, 'Provider');

    const server = express();
    server.use(express.json());
    server.use((request, _response, next) => {
        request.user = { directories: { root: directory } };
        next();
    });
    server.use(router);
    app = http.createServer(server);
    base = `http://127.0.0.1:${await listen(app)}`;
});

afterAll(async () => {
    await new Promise(resolve => provider.close(resolve));
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
});

describe('parseProviderRequest', () => {
    test('derives the secret name from the host of the address', () => {
        const parsed = parseProviderRequest({ url: 'https://API.Example.com:8443/v1/speech', body: { text: 'hi' } });
        expect(parsed.secretKey).toBe(`${HOST_SECRET_PREFIX}api.example.com:8443`);
        expect(parsed.method).toBe('POST');
        expect(parsed.headers['Content-Type']).toBe('application/json');
        expect(parsed.body).toBe('{"text":"hi"}');
        expect(parsed.auth).toEqual({ mode: 'bearer', name: 'Authorization', prefix: 'Bearer ', optional: false });
    });

    test.each([
        ['no address', {}],
        ['a file address', { url: 'file:///etc/passwd' }],
        ['a user name in the address', { url: 'https://user:pass@api.example.com/' }],
        ['another method', { url: 'https://api.example.com/', method: 'DELETE' }],
        ['a body on GET', { url: 'https://api.example.com/', method: 'GET', body: {} }],
        ['a credential header', { url: 'https://api.example.com/', headers: { Authorization: 'Bearer other' } }],
        ['a cookie header', { url: 'https://api.example.com/', headers: { cookie: 'a=b' } }],
        ['the key header itself', { url: 'https://api.example.com/', auth: { mode: 'header', name: 'X-Token' }, headers: { 'x-token': 'other' } }],
        ['a header with a line break', { url: 'https://api.example.com/', headers: { 'X-Model': 'a\r\nb' } }],
        ['an unknown auth mode', { url: 'https://api.example.com/', auth: { mode: 'query' } }],
        ['a header auth without a name', { url: 'https://api.example.com/', auth: { mode: 'header' } }],
    ])('refuses %s', (_name, input) => {
        expect(() => parseProviderRequest(input)).toThrow(ProviderRequestError);
    });
});

describe('built-in keys', () => {
    const { secretKey } = parseProviderRequest({ url: 'https://api.openai.com/v1/decisions', body: {} });

    test('the Decisions API of OpenAI uses the key of the OpenAI connection', () => {
        expect(secretKey).toBe('api_key_openai');
        expect(parseProviderRequest({ url: 'https://API.openai.com:443/v1/decisions?x=1', body: {} }).secretKey).toBe('api_key_openai');
    });

    test.each([
        'http://api.openai.com/v1/decisions',
        'https://api.openai.com/v1/files',
        'https://api.openai.com/v1/decisions/../files',
        'https://api.openai.com/v1/decisions/',
        'https://api.openai.com:8443/v1/decisions',
        'https://api.openai.com.example.com/v1/decisions',
    ])('no other address gets it: %s', url => {
        expect(parseProviderRequest({ url, body: {} }).secretKey).toMatch(HOST_SECRET_PREFIX);
    });
});

describe('POST /send', () => {
    test('uses the saved key that was asked for, and no other one if it is gone', async () => {
        const manager = new SecretManager({ root: directory });
        const name = getHostSecretKey(new URL(providerUrl).host);
        const [{ id: first }] = manager.getSecretState()[name];
        const second = manager.writeSecret(name, 'second-key', 'Second');
        await send({ url: `${providerUrl}/audio`, body: {}, secretId: first });
        expect(seen.at(-1).headers.authorization).toBe(`Bearer ${KEY}`);
        await send({ url: `${providerUrl}/audio`, body: {} });
        expect(seen.at(-1).headers.authorization).toBe('Bearer second-key');
        manager.deleteSecret(name, second);
        manager.rotateSecret(name, first);

        const count = seen.length;
        const response = await send({ url: `${providerUrl}/audio`, body: {}, secretId: second, auth: { mode: 'bearer', optional: true } });
        expect((await response.json()).error).toMatch(/not saved anymore/);
        expect(await (await send({ url: `${providerUrl}/audio`, body: {}, secretId: 5 })).json()).toMatchObject({ error: expect.stringMatching(/secretId/) });
        expect(seen.length).toBe(count);
    });

    test('adds the key saved for the host and passes the answer on', async () => {
        const response = await send({ url: `${providerUrl}/audio`, auth: { mode: 'header', name: 'x-api-key' }, headers: { 'X-Model': 'one' }, body: { text: 'hi' } });
        expect(response.status).toBe(200);
        expect(response.headers.get('x-provider-status')).toBe('200');
        expect(response.headers.get('content-type')).toBe('audio/wav');
        expect(await response.text()).toBe('RIFFdata');
        expect(seen.at(-1).headers['x-api-key']).toBe(KEY);
        expect(seen.at(-1).headers['x-model']).toBe('one');
        expect(seen.at(-1).body).toBe('{"text":"hi"}');
    });

    test('sends a prefix in front of the key', async () => {
        await send({ url: `${providerUrl}/audio`, method: 'GET', auth: { mode: 'header', name: 'Authorization', prefix: 'Token ' } });
        expect(seen.at(-1).headers.authorization).toBe(`Token ${KEY}`);
        expect(seen.at(-1).method).toBe('GET');
    });

    test('does not send anything to a host without a saved key', async () => {
        const count = seen.length;
        const response = await send({ url: `${otherUrl}/audio`, body: {} });
        expect(response.status).toBe(400);
        expect(response.headers.get('x-provider-status')).toBeNull();
        expect((await response.json()).error).toMatch(/No key is saved/);
        expect(seen.length).toBe(count);
    });

    test('sends a JSON request without a key only if the key is optional', async () => {
        const response = await send({ url: `${otherUrl}/audio`, auth: { mode: 'bearer', optional: true }, body: { text: 'hi' } });
        expect(response.headers.get('x-provider-status')).toBe('200');
        expect(seen.at(-1).headers.authorization).toBeUndefined();

        const list = await send({ url: `${otherUrl}/v1/models`, method: 'GET', auth: { mode: 'bearer', optional: true } });
        expect(list.headers.get('x-provider-status')).not.toBeNull();
        expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/v1/models' });

        const count = seen.length;
        for (const request of [{ method: 'GET' }, { body: 'text' }, {}]) {
            const refused = await send({ url: `${otherUrl}/audio`, auth: { mode: 'bearer', optional: true }, ...request });
            expect((await refused.json()).error).toMatch(/No key is saved/);
        }
        expect(seen.length).toBe(count);
    });

    test('uses a saved key even if it is optional', async () => {
        await send({ url: `${providerUrl}/audio`, auth: { mode: 'bearer', optional: true }, body: {} });
        expect(seen.at(-1).headers.authorization).toBe(`Bearer ${KEY}`);
    });

    test('reports an error of the provider without its status and without the key', async () => {
        const response = await send({ url: `${providerUrl}/denied`, auth: { mode: 'header', name: 'x-api-key' }, body: {} });
        expect(response.status).toBe(502);
        expect(response.headers.get('x-provider-status')).toBe('401');
        expect(await response.text()).toBe('bad key [redacted key]');
    });

    test('does not follow a redirect to another host', async () => {
        const count = seen.length;
        const response = await send({ url: `${providerUrl}/moved`, body: {} });
        expect(response.status).toBe(502);
        expect(response.headers.get('x-provider-status')).toBeNull();
        expect(seen.length).toBe(count + 1);
        expect(seen.at(-1).url).toBe('/moved');
    });
});
