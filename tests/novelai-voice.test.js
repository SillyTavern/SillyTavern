import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { Readable } from 'node:stream';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const upstream = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: upstream }));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({
    SECRET_KEYS: { NOVEL: 'api_key_novel' },
    readSecret: () => 'synthetic-token',
}));

const { default: express } = await import('express');
const { router } = await import('../src/endpoints/novelai.js');

describe('NovelAI TTS', () => {
    let server;
    let baseUrl;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories: {} };
            next();
        });
        app.use('/api/novelai', router);
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
    });

    test('posts the speech request to text.novelai.net', async () => {
        const audio = new Uint8Array([1, 2, 3]);
        upstream.mockResolvedValue({
            ok: true,
            body: Readable.from([audio]),
        });

        const response = await fetch(`${baseUrl}/api/novelai/generate-voice`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Hi & bye?', voice: 'Ligeia Seed' }),
        });

        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);

        const [url, options] = upstream.mock.calls[0];
        expect(url).toBe('https://text.novelai.net/ai/generate-voice');
        expect(options.method).toBe('POST');
        expect(options.headers['Content-Type']).toBe('application/json');
        expect(JSON.parse(options.body)).toEqual({ text: 'Hi & bye?', voice: -1, seed: 'Ligeia Seed', opus: false, version: 'v2' });
        expect(options.headers.Authorization).toBe('Bearer synthetic-token');
    });
});
