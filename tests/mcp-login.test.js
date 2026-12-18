import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';
import { createLoginServer } from './util/mcp-login-server.js';
import { createMcpHttpServer } from './util/mcp-server.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
jest.unstable_mockModule('../src/users.js', () => ({ getCookieSecret: () => 'synthetic-cookie' }));
const { router } = await import('../src/endpoints/mcp.js');
const { closeAllMcpSessions } = await import('../src/mcp/sessions.js');

const ORIGIN = 'http://127.0.0.1:8000';
const SECRET = 'synthetic-client-secret';
const user = { profile: { handle: 'someone', admin: true }, directories: { root: '' } };
const folders = [];
let server;
let loginServer;
let otherLoginServer;
let login;
let app;
let base;
let url;

const listen = target => new Promise(resolve => target.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${target.address().port}`)));
const ask = async (route, body = {}, origin = ORIGIN) => {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
};
const addServer = async (details = {}) => (await ask('/save', { name: 'Harbour', type: 'http', url, ...details })).id;
const getConnection = async () => (await ask('/list')).connections[0];
const readFiles = () => ({ connections: fs.readFileSync(path.join(user.directories.root, 'mcp.json'), 'utf8'), secrets: fs.readFileSync(path.join(user.directories.root, 'secrets.json'), 'utf8') });
/** Opens the page of the login server like the browser, and returns the address it leads to. */
const openLoginPage = async address => (await fetch(address, { redirect: 'manual' })).headers.get('location');
const openCallback = async address => {
    const response = await fetch(`${base}/callback${new URL(address).search}`);
    return { status: response.status, text: await response.text() };
};
const signIn = async id => openCallback(await openLoginPage((await ask('/sign-in', { id })).url));

beforeAll(async () => {
    loginServer = createLoginServer();
    otherLoginServer = createLoginServer();
    ({ login } = loginServer);
    server = createMcpHttpServer({ login });
    url = `${await listen(server)}/`;
    const loginUrl = await listen(loginServer);
    const otherLoginUrl = await listen(otherLoginServer);
    Object.assign(server, { loginUrl, ownLoginUrl: loginUrl, otherLoginUrl });

    const api = express();
    api.use(express.json());
    api.use((request, _response, next) => {
        request.user = user;
        next();
    });
    api.use(router);
    app = http.createServer(api);
    base = await listen(app);
});

beforeEach(async () => {
    await closeAllMcpSessions();
    user.directories.root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-mcp-login-'));
    folders.push(user.directories.root);
    user.profile.handle = 'someone';
    login.reset();
    otherLoginServer.login.reset();
    server.requests.length = 0;
    server.sessions.clear();
    Object.assign(server, { loginUrl: server.ownLoginUrl, neededScope: '' });
});

afterAll(async () => {
    await closeAllMcpSessions();
    for (const x of [server, loginServer, otherLoginServer, app]) {
        x.closeAllConnections();
        await new Promise(resolve => x.close(resolve));
    }
    folders.forEach(x => fs.rmSync(x, { recursive: true, force: true }));
});

describe('Signing in to an MCP server with the browser', () => {
    test('gives access to its tools and keeps the tokens with the secrets', async () => {
        const id = await addServer();
        expect(await ask('/tools', { id })).toMatchObject({ status: 502, needsLogin: true });
        expect(login.requests.map(x => x.path)).not.toContain('/register');

        const result = await signIn(id);
        expect(result.status).toBe(200);
        expect(result.text).toContain(id);
        expect((await ask('/tools', { id })).tools).toHaveLength(6);
        expect(await getConnection()).toMatchObject({ isSignedIn: true, hasKey: false });

        const [token] = login.accessTokens.keys();
        const { connections, secrets } = readFiles();
        expect(secrets).toContain(token);
        expect(connections + JSON.stringify(await ask('/list'))).not.toMatch(/access-|refresh-/);
    });

    test('renews an old token once, also for requests at the same time', async () => {
        const id = await addServer();
        await signIn(id);
        login.accessTokens.clear();
        const results = await Promise.all([1, 2, 3].map(() => ask('/tools', { id })));
        expect(results.map(x => x.status)).toEqual([200, 200, 200]);
        expect(login.requests.filter(x => x.body.includes('refresh_token='))).toHaveLength(1);
    });

    test('is needed again when the token cannot be renewed', async () => {
        const id = await addServer();
        await signIn(id);
        login.accessTokens.clear();
        login.refreshTokens.clear();
        expect(await ask('/tools', { id })).toMatchObject({ status: 502, needsLogin: true });
        expect(await getConnection()).toMatchObject({ isSignedIn: false });
        await signIn(id);
        expect((await ask('/tools', { id })).status).toBe(200);
    });

    test('asks for more rights when a tool needs them, and keeps the others', async () => {
        const id = await addServer({ auth: { mode: 'auto', scope: 'read' } });
        await signIn(id);
        expect((await ask('/tools', { id })).status).toBe(200);
        server.neededScope = 'write';
        expect(await ask('/call', { id, name: 'echo', args: { text: 'Ahoy' } })).toMatchObject({ status: 502, needsLogin: true });
        await signIn(id);
        expect([...login.accessTokens.values()].at(-1)).toEqual(['read', 'write']);
        expect((await ask('/call', { id, name: 'echo', args: { text: 'Ahoy' } })).content[0].text).toBe('Ahoy');
    });

    test('works once, and only for the user who started it', async () => {
        const id = await addServer();
        const address = await openLoginPage((await ask('/sign-in', { id })).url);
        user.profile.handle = 'someone-else';
        expect((await openCallback(address)).status).toBe(400);
        user.profile.handle = 'someone';
        expect((await openCallback(`${ORIGIN}/api/mcp/callback?code=stolen&state=guessed`)).status).toBe(400);
        expect((await openCallback(address)).status).toBe(200);
        expect((await openCallback(address)).status).toBe(400);
    });

    test('shows why the server declined, as plain text', async () => {
        const id = await addServer();
        login.declined = '<img src=x onerror=alert(1)>';
        const { status, text } = await signIn(id);
        expect(status).toBe(400);
        expect(text).toContain('You were not signed in: &lt;img');
        expect(text).not.toContain('<img');
    });

    test('lets the user copy the address when the browser cannot open it', async () => {
        const id = await addServer();
        const { url: page, needsAddress } = await ask('/sign-in', { id }, 'http://192.168.1.5:8000');
        expect(needsAddress).toBe(true);
        const address = await openLoginPage(page);
        expect(address).toContain('http://localhost:8000/api/mcp/callback?');
        expect((await ask('/sign-in/finish', { address: 'localhost' })).status).toBe(400);
        expect(await ask('/sign-in/finish', { address })).toMatchObject({ status: 200, id });
        expect((await ask('/tools', { id })).status).toBe(200);
    });

    test('registers again when SillyTavern is opened under another address', async () => {
        const id = await addServer();
        await signIn(id);
        const { url: page } = await ask('/sign-in', { id }, 'https://tavern.example.com');
        expect(await openLoginPage(page)).toContain('https://tavern.example.com/api/mcp/callback?');
        expect(login.apps.size).toBe(2);
    });

    test('ends with signing out or with another address of the server', async () => {
        const id = await addServer();
        await signIn(id);
        expect(await ask('/sign-out', { id })).toMatchObject({ isSignedIn: false });
        expect((await ask('/tools', { id })).status).toBe(502);
        await signIn(id);
        await ask('/save', { id, name: 'Harbour', type: 'http', url: `${url}other` });
        expect(await getConnection()).toMatchObject({ isSignedIn: false });
        expect(readFiles().secrets).not.toContain('access-');
    });

    test('asks Google for a token that can be renewed', async () => {
        login.signInPage = 'https://accounts.google.com/o/oauth2/v2/auth';
        const { url: page } = await ask('/sign-in', { id: await addServer() });
        expect(page).toContain('https://accounts.google.com/');
        expect(new URL(page).searchParams.get('access_type')).toBe('offline');
    });

    test('works with an own client ID when the server only accepts known apps', async () => {
        login.canRegister = false;
        const redirectUrl = `${ORIGIN}/api/mcp/callback`;
        const id = await addServer();
        const { status, error } = await ask('/sign-in', { id });
        expect(status).toBe(502);
        expect(error).toContain(redirectUrl);
        expect((await ask('/list')).redirectUrl).toBe(redirectUrl);

        login.apps.set('my-app', { client_id: 'my-app', client_secret: SECRET, redirect_uris: [redirectUrl] });
        await ask('/save', { id, name: 'Harbour', type: 'http', url, auth: { mode: 'auto', clientId: 'my-app' }, clientSecret: SECRET });
        expect((await signIn(id)).status).toBe(200);
        expect((await ask('/tools', { id })).status).toBe(200);
        const connection = await getConnection();
        expect(connection).toMatchObject({ hasClientSecret: true, auth: { clientId: 'my-app' } });
        expect(JSON.stringify(connection) + readFiles().connections).not.toContain(SECRET);
    });
});

describe('Logging in to an MCP server without the browser', () => {
    const auth = { mode: 'client', clientId: 'robot' };

    test('works with a client ID and secret, and gets a new token when needed', async () => {
        login.apps.set('robot', { client_id: 'robot', client_secret: SECRET });
        const id = await addServer({ auth, clientSecret: SECRET });
        expect((await ask('/tools', { id })).status).toBe(200);
        login.accessTokens.clear();
        expect((await ask('/tools', { id })).status).toBe(200);
        expect(await ask('/sign-in', { id })).toMatchObject({ status: 400 });
    });

    test('works with a private key that was pasted into one line', async () => {
        const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
        login.apps.set('robot', { client_id: 'robot', public_key: publicKey });
        const clientSecret = String(privateKey.export({ type: 'pkcs8', format: 'pem' })).replace(/\n/g, '');
        const id = await addServer({ auth, clientSecret });
        expect((await ask('/tools', { id })).status).toBe(200);
        expect(JSON.stringify(login.requests)).not.toContain(clientSecret.slice(30, 60));
    });

    test('explains that the secret is wrong', async () => {
        login.apps.set('robot', { client_id: 'robot', client_secret: 'another-secret' });
        const id = await addServer({ auth, clientSecret: SECRET });
        const { needsLogin, error } = await ask('/tools', { id });
        expect(needsLogin).toBe(true);
        expect(error).not.toContain(SECRET);
    });

    test('never gives the secret to another login server', async () => {
        login.apps.set('robot', { client_id: 'robot', client_secret: SECRET });
        const id = await addServer({ auth, clientSecret: SECRET });
        expect((await ask('/tools', { id })).status).toBe(200);

        login.accessTokens.clear();
        server.loginUrl = server.otherLoginUrl;
        expect((await ask('/tools', { id })).status).toBe(502);
        expect(otherLoginServer.login.requests.map(x => x.path)).not.toContain('/token');

        server.loginUrl = server.ownLoginUrl;
        login.redirectTokensTo = `${server.otherLoginUrl}/token`;
        expect((await ask('/tools', { id })).status).toBe(502);
        expect(otherLoginServer.login.requests.map(x => x.path)).not.toContain('/token');
    });

    test('works with a key in the address and with own headers', async () => {
        const key = 'synthetic key/1';
        const id = await addServer({ url: `${url}open?key={key}`, auth: { mode: 'key' }, key, headers: { 'X-Team': 'harbour-team' } });
        expect((await ask('/tools', { id })).status).toBe(200);
        expect(server.requests[0]).toMatchObject({ url: '/open?key=synthetic%20key%2F1', headers: { 'x-team': 'harbour-team' } });
        expect(server.requests[0].headers).not.toHaveProperty('authorization');
        expect(await getConnection()).toMatchObject({ url: `${url}open?key={key}`, headers: ['X-Team'] });
        expect(readFiles().connections).not.toMatch(/synthetic|harbour-team/);
    });

    test('does not send the own headers to the login server', async () => {
        login.apps.set('robot', { client_id: 'robot', client_secret: SECRET });
        const id = await addServer({ auth, clientSecret: SECRET, headers: { 'X-Team': 'harbour-team' } });
        expect((await ask('/tools', { id })).status).toBe(200);
        expect(login.requests.length).toBeGreaterThan(0);
        expect(JSON.stringify(login.requests)).not.toContain('harbour-team');
    });
});
