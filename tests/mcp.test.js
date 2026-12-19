/* eslint-disable playwright/no-standalone-expect, playwright/expect-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';
import { createMcpHttpServer, PIXEL } from './util/mcp-server.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
process.env.SILLYTAVERN_MCP_ALLOWLOCALPROGRAMS = 'true';
process.env.ST_TEST_UNRELATED = 'belongs to SillyTavern';
jest.unstable_mockModule('../src/users.js', () => ({ getCookieSecret: () => 'synthetic-cookie' }));
const { router } = await import('../src/endpoints/mcp.js');
const { closeAllMcpSessions } = await import('../src/mcp/sessions.js');
const { getIconAddresses } = await import('../src/mcp/icons.js');
const { createAppPolicy } = await import('../src/mcp/app-frame.js');

// Every test opens several connections, which takes longer on a busy computer
jest.setTimeout(20 * 1000);

const KEY = 'synthetic-mcp-key';
const PROGRAM = fileURLToPath(new URL('./util/mcp-server.js', import.meta.url));
const user = { profile: { handle: 'someone', admin: true }, directories: { root: '' } };
let server;
let other;
let app;
let base;
let url;
const folders = [];

const listen = target => new Promise(resolve => target.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${target.address().port}`)));
const post = (route, body = {}, options = {}) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...options });
const ask = async (route, body) => {
    const response = await post(route, body);
    return { status: response.status, ...await response.json() };
};
const useNewFolder = () => {
    user.directories.root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-mcp-'));
    folders.push(user.directories.root);
};
const getTarget = async id => (await ask('/list')).connections.find(x => x.id === id).target;
const call = async (id, name, args = {}) => ask('/call', { id, target: await getTarget(id), name, args });
const addServer = async (details = {}) => (await ask('/save', { name: 'Harbour', type: 'http', url, ...details })).id;
const addProgram = async (details = {}) => (await ask('/save', { name: 'Notes', type: 'stdio', command: process.execPath, args: [PROGRAM], ...details })).id;

beforeAll(async () => {
    server = createMcpHttpServer({ key: KEY });
    other = createMcpHttpServer();
    url = await listen(server);
    server.redirectTo = await listen(other);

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
    useNewFolder();
    user.profile.admin = true;
    for (const x of [server, other]) {
        x.mcp.seen.length = x.mcp.cancelled.length = x.requests.length = 0;
        x.sessions.clear();
    }
});

afterAll(async () => {
    await closeAllMcpSessions();
    for (const x of [server, other, app]) {
        x.closeAllConnections();
        await new Promise(resolve => x.close(resolve));
    }
    folders.forEach(x => fs.rmSync(x, { recursive: true, force: true }));
});

describe('MCP connections', () => {
    test('are listed without their key', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        const { connections } = await ask('/list');
        expect(connections).toEqual([{ id, name: 'Harbour', target: expect.any(String), type: 'http', url: `${url}/`, auth: { mode: 'key' }, hasKey: true, hasClientSecret: false, isSignedIn: false, env: [], headers: [] }]);
        expect(fs.readFileSync(path.join(user.directories.root, 'mcp.json'), 'utf8')).not.toContain(KEY);
    });

    test('keep their key when they are renamed, but not for another server', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        const renamed = await ask('/save', { id, name: 'Ferries', type: 'http', url, auth: { mode: 'key' } });
        expect(renamed).toMatchObject({ id, name: 'Ferries', hasKey: true });
        const moved = await ask('/save', { id, name: 'Ferries', type: 'http', url: server.redirectTo, auth: { mode: 'key' } });
        expect(moved).toMatchObject({ id, hasKey: false });
    });

    test('are gone with their key after deleting', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        await ask('/delete', { id });
        expect((await ask('/list')).connections).toEqual([]);
        expect(fs.readFileSync(path.join(user.directories.root, 'secrets.json'), 'utf8')).not.toContain(KEY);
    });

    test.each([
        ['no name', { name: ' ' }],
        ['no address', { url: '' }],
        ['a file address', { url: 'file:///etc/passwd' }],
        ['a password in the address', { url: 'https://user:pass@example.com' }],
        ['an unknown login', { auth: { mode: 'magic' } }],
        ['a key with a line break', { auth: { mode: 'key' }, key: 'a\nb' }],
        ['no client ID', { auth: { mode: 'client' }, clientSecret: 'x' }],
        ['a header with a line break', { headers: { 'X-Team': 'a\nb' } }],
        ['a header that belongs to the request', { headers: { Host: 'example.com' } }],
        ['arguments that are no list', { type: 'stdio', command: 'node', args: 'a b' }],
        ['an invalid variable name', { type: 'stdio', command: 'node', env: { 'A=B': 'x' } }],
    ])('cannot be saved with %s', async (_label, details) => {
        const result = await ask('/save', { name: 'Harbour', type: 'http', url, ...details });
        expect(result.status).toBe(400);
        expect((await ask('/list')).connections).toEqual([]);
    });
});

describe('MCP connections of extensions', () => {
    const ID = 'third-party/Harbour/tides';
    const addExtension = servers => {
        user.directories.extensions = path.join(user.directories.root, 'extensions');
        const folder = path.join(user.directories.extensions, 'Harbour');
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ mcp_servers: servers }));
    };
    const getConnection = async () => (await ask('/list')).connections.find(x => x.id === ID);

    afterEach(() => delete user.directories.extensions);

    test('are listed, without those that cannot be used', async () => {
        addExtension({ tides: { name: 'Tides', url, login: 'key' }, broken: { url: 'file:///etc' }, program: { command: 'node' }, empty: null });
        const { connections } = await ask('/list');
        expect(connections).toEqual([expect.objectContaining({ id: ID, name: 'Tides', url: new URL(url).href, auth: { mode: 'key' }, extension: 'third-party/Harbour', hasKey: false })]);
    });

    test('keep the login of the user, but not for another server', async () => {
        addExtension({ tides: { url } });
        await ask('/save', { id: ID, name: 'Mine', type: 'stdio', command: 'node', url: 'https://example.com', auth: { mode: 'key' }, key: KEY });
        expect(await getConnection()).toMatchObject({ name: 'tides', type: 'http', url: new URL(url).href, auth: { mode: 'key' }, hasKey: true });
        expect((await ask('/tools', { id: ID })).tools).not.toHaveLength(0);
        expect(fs.existsSync(path.join(user.directories.root, 'mcp.json'))).toBe(false);

        addExtension({ tides: { url: 'https://example.com/mcp' } });
        expect(await getConnection()).toMatchObject({ auth: { mode: 'auto' }, hasKey: false });
    });

    test('do not use the session of the server they had before', async () => {
        addExtension({ tides: { url: `${url}/open` } });
        await ask('/save', { id: ID, auth: { mode: 'key' }, key: KEY });
        expect((await ask('/tools', { id: ID })).status).toBe(200);
        addExtension({ tides: { url: server.redirectTo } });
        expect((await ask('/tools', { id: ID })).status).toBe(200);
        expect(other.mcp.seen).toContain('tools/list');
    });

    test('do not end up among those of the user, and cannot be deleted', async () => {
        addExtension({ tides: { url } });
        const own = await addServer();
        expect(JSON.parse(fs.readFileSync(path.join(user.directories.root, 'mcp.json'), 'utf8')).connections).toEqual([expect.objectContaining({ id: own })]);
        expect((await ask('/delete', { id: ID })).status).toBe(400);
    });
});

describe('MCP servers over HTTP', () => {
    test('offer the tools of all pages and run them in one session', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        const { tools } = await ask('/tools', { id });
        expect(tools.map(x => x.name)).toEqual(['echo', 'fail', 'slow', 'environment', 'files.read', 'map']);
        expect(await call(id, 'echo', { text: 'Ahoy' })).toMatchObject({ status: 200, content: [{ type: 'text', text: 'Ahoy' }] });
        expect(server.mcp.seen.filter(x => x === 'initialize')).toHaveLength(1);
    });

    test('open one session for requests at the same time', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        await Promise.all([1, 2, 3].map(() => ask('/tools', { id })));
        expect(server.sessions.size).toBe(1);
    });

    test('report a tool that failed as a result', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        expect(await call(id, 'fail')).toMatchObject({ status: 200, isError: true });
    });

    test('tell the user when the key is wrong', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: 'wrong' });
        expect(await ask('/tools', { id })).toMatchObject({ status: 502, needsLogin: true });
    });

    test('cannot make the key appear in an error', async () => {
        const id = await addServer({ url: `${url}/leaky`, auth: { mode: 'key' }, key: KEY });
        const { status, error } = await ask('/tools', { id });
        expect(status).toBe(502);
        expect(error).not.toContain(KEY);
    });

    test('cannot send more than fits into the memory', async () => {
        const id = await addServer({ url: `${url}/endless`, auth: { mode: 'key' }, key: KEY });
        const { status, error } = await ask('/tools', { id });
        expect(status).toBe(502);
        expect(error).toContain('The answer of the server is too large.');
    });

    test('cannot pass the key on to another server', async () => {
        const id = await addServer({ url: `${url}/moved`, auth: { mode: 'key' }, key: KEY });
        expect((await ask('/tools', { id })).status).toBe(502);
        expect(other.requests).toEqual([]);
    });

    test('can be used again after a restart, without running a tool twice', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        await call(id, 'echo', { text: 'one' });
        server.sessions.clear();
        expect((await call(id, 'echo', { text: 'two' })).content[0].text).toBe('two');
        expect(server.mcp.seen.filter(x => x === 'tools/call echo')).toHaveLength(2);
    });

    test('are told when the user stops a tool', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        const controller = new AbortController();
        const result = post('/call', { id, target: await getTarget(id), name: 'slow' }, { signal: controller.signal });
        while (!server.mcp.seen.includes('tools/call slow')) await new Promise(resolve => setTimeout(resolve, 10));
        controller.abort();
        await expect(result).rejects.toThrow();
        for (let i = 0; i < 200 && !server.mcp.cancelled.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
        expect(server.mcp.cancelled).toHaveLength(1);
        expect((await call(id, 'echo', { text: 'still here' })).content[0].text).toBe('still here');
    });

    test('end their session when the user disconnects', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        await ask('/tools', { id });
        await ask('/disconnect', { id });
        expect(server.sessions.size).toBe(0);
    });

    test('belong to one user', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        useNewFolder();
        expect((await ask('/tools', { id })).status).toBe(400);
    });

    test('get nothing that was meant for the server before', async () => {
        const id = await addServer();
        const target = await getTarget(id);
        await addServer({ id, url: server.redirectTo });
        expect(await getTarget(id)).not.toBe(target);
        for (const [route, body] of [['/call', { name: 'echo', args: { text: 'secret' } }], ['/resource', { uri: 'ui://test/board' }]]) {
            expect(await ask(route, { id, target, ...body })).toMatchObject({ status: 400, error: expect.stringContaining('another server') });
        }
        expect(other.requests).toEqual([]);
    });

    test('that cannot be reached give an error', async () => {
        const id = await addServer({ url: 'http://127.0.0.1:9' });
        expect((await ask('/tools', { id })).status).toBe(502);
    });
});

describe('Icons of an MCP server', () => {
    const image = `data:image/png;base64,${PIXEL}`;
    const getIcon = async id => {
        await ask('/tools', { id });
        return (await ask('/icon', { id })).icon;
    };

    afterEach(() => {
        other.mcp.icons = null;
        other.favicon = '';
    });

    test('come from the server, or from its website', async () => {
        other.mcp.icons = [{ src: image }];
        expect(await getIcon(await addServer({ url: server.redirectTo }))).toBe(image);
        other.mcp.icons = null;
        other.favicon = PIXEL;
        expect(await getIcon(await addServer({ url: server.redirectTo }))).toBe(image);
        expect(other.requests.filter(x => x.url === '/favicon.ico')).toHaveLength(1);
    });

    test('are empty when there is none, or when the server is not connected', async () => {
        other.mcp.icons = [{ src: 'data:text/html,<b>no image</b>' }];
        const id = await addServer({ url: server.redirectTo });
        expect(await getIcon(id)).toBe('');
        await ask('/disconnect', { id });
        expect((await ask('/icon', { id })).icon).toBe('');
        expect(other.sessions.size).toBe(0);
    });

    test('never come from other websites', () => {
        const getAddresses = (src, url) => getIconAddresses([{ src: 'https://tracker.example/a.png' }, { src: 'http://harbour.example/a.png' }, { src: 'https://notharbour.example/a.png' }, { src: 'file:///a.png' }, { src, theme: 'light' }], url);
        const website = ['https://mcp.harbour.example/favicon.ico', 'https://harbour.example/favicon.ico'];
        for (const src of ['https://harbour.example/a.svg', 'https://mcp.harbour.example/a.svg', 'https://files.mcp.harbour.example/a.svg', image]) {
            expect(getAddresses(src, 'https://mcp.harbour.example/mcp')).toEqual([src, ...website]);
        }
        expect(getAddresses('https://harbour.example/a.svg', '')).toEqual([]);
    });
});

describe('Pages of an MCP server', () => {
    const html = '<!DOCTYPE html><p>Board</p>';
    beforeEach(() => server.mcp.app = { html, meta: { csp: { connectDomains: ['https://api.example.com'] } } });
    afterEach(() => server.mcp.app = null);
    const getPolicy = async csp => {
        const response = await fetch(`${base}/app-frame?csp=${encodeURIComponent(JSON.stringify(csp))}`);
        return Object.fromEntries(response.headers.get('content-security-policy').split('; ').map(x => [x.split(' ')[0], x.split(' ').slice(1)]));
    };

    test('are announced, and come with their tools', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        const { tools } = await ask('/tools', { id });
        expect(server.mcp.capabilities.extensions).toEqual({ 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } });
        expect(tools.find(x => x.name === 'board')._meta.ui.resourceUri).toBe('ui://test/board');
        const { contents: [page] } = await ask('/resource', { id, target: await getTarget(id), uri: 'ui://test/board' });
        expect(page).toMatchObject({ text: html, _meta: { ui: { csp: { connectDomains: ['https://api.example.com'] } } } });
    });

    test('run in a frame that blocks everything by default', async () => {
        for (const policy of [await getPolicy({}), await getPolicy(null), await getPolicy({ connectDomains: 'https://a.example' })]) {
            expect(policy).toMatchObject({ 'default-src': ['\'none\''], 'connect-src': ['\'none\''], 'frame-src': ['\'none\''], 'base-uri': ['\'none\''], 'sandbox': ['allow-scripts', 'allow-forms'] });
            expect(policy['script-src'].join()).not.toMatch(/self|http/);
        }
    });

    test('can use the addresses they declared', async () => {
        const policy = await getPolicy({ connectDomains: ['https://api.example.com', 'wss://live.example.com:8443'], resourceDomains: ['https://*.example.org'], frameDomains: ['https://video.example.com'] });
        expect(policy['connect-src']).toEqual(['https://api.example.com', 'wss://live.example.com:8443']);
        expect(policy['script-src']).toContain('https://*.example.org');
        expect(policy['img-src']).toContain('https://*.example.org');
        expect(policy['frame-src']).toEqual(['https://video.example.com']);
    });

    test('cannot change the policy or declare SillyTavern itself', async () => {
        const { port } = new URL(base);
        const policy = await getPolicy({
            connectDomains: ['*', 'https:', '\'self\'', 'https://a.example; script-src *', 'https://a.example https://b.example', `http://localhost:${port}`, 'http://127.0.0.1', 'http://localhost:*', null, {}],
        });
        expect(policy['connect-src']).toEqual(['\'none\'']);
        expect(policy['sandbox']).not.toContain('allow-same-origin');
    });

    test('cannot declare SillyTavern with a wildcard either', () => {
        const connectDomains = ['https://st.example.com', 'https://*.example.com', 'wss://*.COM', 'https://*.other.example.com', 'https://*.ample.com'];
        expect(createAppPolicy({ connectDomains }, { hostname: 'ST.example.com', port: '8000' })).toContain('connect-src https://*.other.example.com https://*.ample.com;');
    });
});

describe('Questions of an MCP server', () => {
    const question = { message: 'Which dock?', requestedSchema: { type: 'object', properties: { dock: { type: 'string', enum: ['North', 'South'] } } } };
    beforeEach(() => server.mcp.question = question);
    const start = async () => call(await addServer({ auth: { mode: 'key' }, key: KEY }), 'ask');

    test('wait for the user, whose answer goes to the tool', async () => {
        const { callId, question: asked } = await start();
        expect(asked).toMatchObject(question);
        const { content } = await ask('/call/answer', { callId, action: 'accept', content: { dock: 'South' } });
        expect(JSON.parse(content[0].text)).toEqual({ action: 'accept', content: { dock: 'South' } });
        expect((await ask('/call/answer', { callId, action: 'accept' })).status).toBe(400);
    });

    test('can be skipped', async () => {
        const { callId } = await start();
        const { content } = await ask('/call/answer', { callId, action: 'decline' });
        expect(JSON.parse(content[0].text)).toEqual({ action: 'decline' });
    });

    test('belong to the call that asked, also when another one started later', async () => {
        const id = await addServer({ auth: { mode: 'key' }, key: KEY });
        await ask('/tools', { id });
        const first = call(id, 'ask', { message: 'From the first?', delay: 500 });
        while (!server.mcp.seen.includes('tools/call ask')) await new Promise(resolve => setTimeout(resolve, 10));
        const second = call(id, 'ask', { message: 'From the second?' });
        const results = await Promise.all([first, second]);
        expect(results.map(x => x.question.message)).toEqual(['From the first?', 'From the second?']);
        for (const { callId } of results) await ask('/call/cancel', { callId });
    });

    test('can only be answered by the same user', async () => {
        const { callId } = await start();
        user.profile.handle = 'someone-else';
        expect((await ask('/call/answer', { callId, action: 'accept' })).status).toBe(400);
    });

    test('end with the call when the user stops the reply', async () => {
        const { callId } = await start();
        expect((await ask('/call/cancel', { callId })).status).toBe(200);
        for (let i = 0; i < 200 && !server.mcp.cancelled.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
        expect(server.mcp.cancelled).toHaveLength(1);
    });
});

describe('MCP servers that are local programs', () => {
    test('get their arguments, folder and variables, and nothing else of SillyTavern', async () => {
        const cwd = fs.realpathSync(user.directories.root);
        const id = await addProgram({ args: [PROGRAM, 'a b', '$HOME & whoami'], cwd, env: { TEST_TOKEN: 'synthetic-token' } });
        const result = await call(id, 'environment');
        expect(JSON.parse(result.content[0].text)).toEqual({ token: 'synthetic-token', other: null, args: ['a b', '$HOME & whoami'], cwd });
        expect((await ask('/list')).connections[0]).toMatchObject({ env: ['TEST_TOKEN'] });
        await ask('/disconnect', { id });
    });

    test('explain why they did not start, without the stored values', async () => {
        const id = await addProgram({ args: [PROGRAM, '--broken'], env: { TEST_TOKEN: 'synthetic-token' } });
        const { status, error } = await ask('/tools', { id });
        expect(status).toBe(502);
        expect(error).toContain('Cannot start with [redacted]');
    });

    test('that do not exist give an error', async () => {
        const id = await addProgram({ command: 'st-no-such-program' });
        expect((await ask('/tools', { id })).status).toBe(502);
    });

    test('are only for admins', async () => {
        const id = await addProgram();
        user.profile.admin = false;
        expect((await ask('/tools', { id })).status).toBe(400);
        expect((await ask('/save', { name: 'Notes', type: 'stdio', command: 'node' })).status).toBe(400);
        expect((await ask('/list')).localPrograms).toBe(false);
    });
});
