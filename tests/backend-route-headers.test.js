import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const upstream = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: upstream }));
jest.unstable_mockModule('../src/users.js', () => ({ getCookieSecret: () => 'synthetic-cookie' }));
const { SecretManager, SECRET_KEYS } = await import('../src/endpoints/secrets.js');
const { TEXTGEN_TYPES } = await import('../src/constants.js');

const serverUrl = 'http://127.0.0.1:5001';
let directory;
let server;
let base;
const post = async (route, body) => fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'st-backend-headers-'));
    const manager = new SecretManager({ root: directory });
    manager.writeSecret(SECRET_KEYS.KOBOLDCPP, 'synthetic-kobold', 'Kobold');
    manager.writeSecret(SECRET_KEYS.TOGETHERAI, 'synthetic-together', 'Together');
    const { default: express } = await import('express');
    const { router: caption } = await import('../src/endpoints/openai.js');
    const { router: search } = await import('../src/endpoints/search.js');
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = { directories: { root: directory }, profile: { name: 'Synthetic' } }; next(); });
    app.use('/openai', caption);
    app.use('/search', search);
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
    upstream.mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'Synthetic caption' } }] }) });
});

describe('self-hosted backend routes use the key of the backend they serve', () => {
    test('KoboldCpp captioning sends the KoboldCpp key', async () => {
        const response = await post('/openai/caption-image', { api: 'koboldcpp', api_type: TEXTGEN_TYPES.TOGETHERAI, server_url: serverUrl, image: 'data:image/png;base64,AA==', prompt: 'Describe', model: 'model' });
        expect(response.status).toBe(200);
        const [url, options] = upstream.mock.calls[0];
        expect(String(url)).toBe(`${serverUrl}/v1/chat/completions`);
        expect(options.headers.Authorization === 'Bearer synthetic-kobold').toBe(true);
    });

    test('KoboldCpp web search sends the KoboldCpp key', async () => {
        const response = await post('/search/koboldcpp', { query: 'synthetic', url: serverUrl, api_type: TEXTGEN_TYPES.TOGETHERAI });
        expect(response.status).toBe(200);
        const [url, options] = upstream.mock.calls[0];
        expect(String(url)).toBe(`${serverUrl}/api/extra/websearch`);
        expect(options.headers.Authorization === 'Bearer synthetic-kobold').toBe(true);
    });
});
