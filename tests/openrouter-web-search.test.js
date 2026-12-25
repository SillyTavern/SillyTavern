import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const fetchMock = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));

const MODELS_URL = 'https://openrouter.ai/api/v1/models';
const COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
const SEARCH_TOOL = { type: 'openrouter:web_search', parameters: { max_uses: 3 } };

describe('OpenRouter web search', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    let tempDir;
    /** @type {import('express').Request} */
    let lastRequest;

    beforeAll(async () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-openrouter-'));
        const { default: express } = await import('express');
        const { setConfigFilePath } = await import('../src/util.js');
        setConfigFilePath('../default/config.yaml');
        const { writeSecret, SECRET_KEYS } = await import('../src/endpoints/secrets.js');
        writeSecret({ root: tempDir }, SECRET_KEYS.OPENROUTER, 'test-key');
        const { router } = await import('../src/endpoints/backends/chat-completions.js');
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories: { root: tempDir } };
            lastRequest = req;
            next();
        });
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const address = server.address();
        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
        if (server) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    beforeEach(() => {
        fetchMock.mockReset();
        fetchMock.mockImplementation(async (url) => {
            if (url === MODELS_URL) {
                return {
                    ok: true,
                    json: async () => ({
                        data: [
                            { id: 'tools/model', supported_parameters: ['tools', 'temperature'] },
                            { id: 'plain/model', supported_parameters: ['temperature'] },
                        ],
                    }),
                };
            }
            return { ok: true, json: async () => ({ choices: [] }) };
        });
    });

    async function generate(body) {
        const response = await fetch(`${baseUrl}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: 'openrouter',
                stream: false,
                messages: [{ role: 'user', content: 'Hello' }],
                ...body,
            }),
        });
        expect(response.status).toBe(200);
        const completion = fetchMock.mock.calls.find(([url]) => url === COMPLETIONS_URL);
        expect(completion).toBeDefined();
        return JSON.parse(completion[1].body);
    }

    test('uses the web search server tool for models that support tools', async () => {
        const body = await generate({ model: 'tools/model', enable_web_search: true });

        expect(body.plugins).toEqual([]);
        expect(body.tools).toEqual([SEARCH_TOOL]);
    });

    test('sends nothing if the request is stopped while the model list is loading', async () => {
        const controller = new AbortController();
        const ended = new Promise(resolve => fetchMock.mockImplementation(async () => {
            const closed = new Promise(done => lastRequest.socket.once('close', done));
            jest.spyOn(lastRequest.res, 'end').mockImplementation(resolve);
            controller.abort();
            await closed;
            return { ok: true, json: async () => ({ data: [{ id: 'new/model', supported_parameters: ['tools'] }] }) };
        }));
        const request = fetch(`${baseUrl}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_completion_source: 'openrouter', messages: [], model: 'new/model', enable_web_search: true }),
            signal: controller.signal,
        });

        await expect(request).rejects.toThrow();
        await ended;
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([MODELS_URL]);
    });

    test('keeps client function tools alongside the server tool', async () => {
        const clientTool = { type: 'function', function: { name: 'roll', parameters: {} } };
        const body = await generate({ model: 'tools/model', enable_web_search: true, tools: [clientTool], tool_choice: 'auto' });

        expect(body.tools).toEqual([clientTool, SEARCH_TOOL]);
        expect(body.tool_choice).toBe('auto');
    });

    test('falls back to the web plugin for models without tool support', async () => {
        const body = await generate({ model: 'plain/model', enable_web_search: true });

        expect(body.plugins).toEqual([{ id: 'web' }]);
        expect(body.tools).toBeUndefined();
    });

    test.each([
        ['a text prompt', { messages: 'Hello' }],
        ['a response schema', { json_schema: { name: 'answer', value: { type: 'object' } } }],
        ['selected providers', { provider: ['DeepInfra'] }],
        ['selected quantizations', { quantizations: ['fp4'] }],
    ])('keeps the web plugin for %s', async (_, fields) => {
        const body = await generate({ model: 'tools/model', enable_web_search: true, ...fields });

        expect(body.plugins).toEqual([{ id: 'web' }]);
        expect(body.tools).toBeUndefined();
    });

    test('sends neither when web search is disabled', async () => {
        const body = await generate({ model: 'tools/model', enable_web_search: false });

        expect(body.plugins).toEqual([]);
        expect(body.tools).toBeUndefined();
        expect(fetchMock.mock.calls.some(([url]) => url === MODELS_URL)).toBe(false);
    });
});
