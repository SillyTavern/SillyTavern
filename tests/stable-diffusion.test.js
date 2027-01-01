import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const fetchMock = jest.fn();
const readSecretMock = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({
    readSecret: readSecretMock,
    SECRET_KEYS: {
        ORVADO: 'api_key_orvado',
    },
}));

jest.unstable_mockModule('../src/nanogpt-host.js', () => ({ NANOGPT_HOST: 'https://nano-gpt.com' }));

describe('ComfyUI generation', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;

    beforeAll(async () => {
        const { default: express } = await import('express');
        const { router } = await import('../src/endpoints/stable-diffusion.js');
        const app = express();
        app.use(express.json());
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const address = server.address();
        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });

    beforeEach(() => {
        fetchMock.mockReset();
    });

    test('skips output nodes without images', async () => {
        fetchMock
            .mockResolvedValueOnce({ ok: true, json: async () => ({ prompt_id: 'prompt-1' }) })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    'prompt-1': {
                        status: { status_str: 'success' },
                        outputs: {
                            117: { a_images: [{ filename: 'comparison.png' }] },
                            197: { images: [{ filename: 'result.png', subfolder: '', type: 'temp' }] },
                        },
                    },
                }),
            })
            .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer });

        const response = await fetch(`${baseUrl}/comfy/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'http://127.0.0.1:8188', prompt: '{}' }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ format: 'png', data: 'AQID' });
    });

    test('falls back to gifs when no output node has images', async () => {
        fetchMock
            .mockResolvedValueOnce({ ok: true, json: async () => ({ prompt_id: 'prompt-2' }) })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    'prompt-2': {
                        status: { status_str: 'success' },
                        outputs: {
                            10: { text: ['some non-media output'] },
                            42: { gifs: [{ filename: 'animation.webp', subfolder: '', type: 'output' }] },
                        },
                    },
                }),
            })
            .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => Uint8Array.from([4, 5, 6]).buffer });

        const response = await fetch(`${baseUrl}/comfy/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'http://127.0.0.1:8188', prompt: '{}' }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ format: 'webp', data: 'BAUG' });
    });

    test('reports an error when no output has images or gifs', async () => {
        fetchMock
            .mockResolvedValueOnce({ ok: true, json: async () => ({ prompt_id: 'prompt-3' }) })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    'prompt-3': {
                        status: { status_str: 'success' },
                        outputs: {
                            10: { text: ['no media at all'] },
                        },
                    },
                }),
            });

        const response = await fetch(`${baseUrl}/comfy/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'http://127.0.0.1:8188', prompt: '{}' }),
        });

        expect(response.status).toBe(500);
        expect(await response.text()).toContain('did not return any recognizable outputs');
    });
});

describe('Custom OpenAI-compatible image links', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    const ENDPOINT = 'http://images.example:9000/v1';
    const image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer;

    /**
     * @param {number} status
     * @param {string} [location]
     */
    const redirect = (status, location) => ({ ok: false, status, headers: new Map(location ? [['location', location]] : []) });
    const imageAnswer = () => ({ ok: true, status: 200, headers: new Map(), arrayBuffer: async () => image });
    const linkAnswer = (url) => ({ ok: true, status: 200, json: async () => ({ data: [{ url }] }) });

    const generate = () => fetch(`${baseUrl}/custom-openai/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: ENDPOINT, prompt: 'cat' }),
    });

    beforeAll(async () => {
        const { default: express } = await import('express');
        const { router } = await import('../src/endpoints/stable-diffusion.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = /** @type {any} */ ({ directories: {} });
            next();
        });
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    });

    afterAll(async () => {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });

    beforeEach(() => {
        fetchMock.mockReset();
        jest.spyOn(console, 'debug').mockImplementation(() => { });
        jest.spyOn(console, 'error').mockImplementation(() => { });
    });

    test('loads a link to the endpoint without the strict agent', async () => {
        fetchMock.mockResolvedValueOnce(linkAnswer('http://images.example:9000/out/1.png')).mockResolvedValueOnce(imageAnswer());

        const response = await generate();

        expect(response.status).toBe(200);
        expect(fetchMock.mock.calls[1][1]).toEqual({ redirect: 'manual' });
    });

    test('checks a redirect from the endpoint to another host', async () => {
        fetchMock
            .mockResolvedValueOnce(linkAnswer('http://images.example:9000/out/1.png'))
            .mockResolvedValueOnce(redirect(302, 'http://127.0.0.1:8080/secret'))
            .mockResolvedValueOnce(imageAnswer());

        const response = await generate();

        expect(response.status).toBe(200);
        expect(fetchMock.mock.calls[2][0]).toBe('http://127.0.0.1:8080/secret');
        expect(fetchMock.mock.calls[2][1]).toEqual(expect.objectContaining({ redirect: 'manual', agent: expect.anything() }));
    });

    test('follows a relative redirect on the endpoint', async () => {
        fetchMock
            .mockResolvedValueOnce(linkAnswer('http://images.example:9000/out/1.png'))
            .mockResolvedValueOnce(redirect(307, '/files/1.png'))
            .mockResolvedValueOnce(imageAnswer());

        expect((await generate()).status).toBe(200);
        expect(fetchMock.mock.calls[2]).toEqual(['http://images.example:9000/files/1.png', { redirect: 'manual' }]);
    });

    test('stops after too many redirects', async () => {
        fetchMock.mockResolvedValueOnce(linkAnswer('http://images.example:9000/a'));
        fetchMock.mockResolvedValue(redirect(302, 'http://images.example:9000/a'));

        expect((await generate()).status).toBe(500);
        expect(fetchMock).toHaveBeenCalledTimes(7);
    });
});

describe('Orvado image generation', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpgBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);

    beforeAll(async () => {
        const { default: express } = await import('express');
        const { router } = await import('../src/endpoints/stable-diffusion.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = /** @type {any} */ ({ directories: {} });
            next();
        });
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    });

    afterAll(async () => {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });

    beforeEach(() => {
        fetchMock.mockReset();
        readSecretMock.mockReset();
        jest.spyOn(console, 'debug').mockImplementation(() => { });
        jest.spyOn(console, 'warn').mockImplementation(() => { });
        jest.spyOn(console, 'error').mockImplementation(() => { });
    });

    test('lists only image models from the Orvado catalog', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                data: [
                    { id: 'gpt-image-2.6-sunburst', modality: 'image', endpoints: ['/v1/images/generations'] },
                    { id: 'nano-banana-3', modality: 'image', endpoints: ['/v1/images/generations'] },
                    { id: 'claude-sonnet-5-5', modality: 'text', endpoints: ['/v1/chat/completions'] },
                    { id: 'kling-4.0', modality: 'video', endpoints: ['/v1/videos/generations'] },
                ],
            }),
        });

        const response = await fetch(`${baseUrl}/orvado/models`, { method: 'POST' });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            data: [
                { value: 'gpt-image-2.6-sunburst', text: 'gpt-image-2.6-sunburst' },
                { value: 'nano-banana-3', text: 'nano-banana-3' },
            ],
        });
        expect(fetchMock).toHaveBeenCalledWith('https://orvado.dev/v1/pricing', { method: 'GET' });
    });

    test('returns 400 when API key is missing', async () => {
        readSecretMock.mockReturnValue('');

        const response = await fetch(`${baseUrl}/orvado/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: 'a mountain lake', model: 'nano-banana-3' }),
        });

        expect(response.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('returns 400 when prompt or model is missing', async () => {
        readSecretMock.mockReturnValue('test-key');

        const response = await fetch(`${baseUrl}/orvado/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: '   ', model: 'nano-banana-3' }),
        });

        expect(response.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('generates an image from inline b64_json and passes quality when provided', async () => {
        readSecretMock.mockReturnValue('test-key');
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
                data: [{ b64_json: Buffer.from(pngBytes).toString('base64') }],
            }),
        });

        const response = await fetch(`${baseUrl}/orvado/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt: 'a sunlit forest',
                model: 'gpt-image-2.6-sunburst',
                size: '1024x1024',
                quality: 'high',
            }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            format: 'png',
            data: Buffer.from(pngBytes).toString('base64'),
        });
        expect(fetchMock).toHaveBeenCalledWith(
            'https://orvado.dev/v1/images/generations',
            expect.objectContaining({
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer test-key',
                },
                body: JSON.stringify({
                    prompt: 'a sunlit forest',
                    model: 'gpt-image-2.6-sunburst',
                    n: 1,
                    response_format: 'b64_json',
                    size: '1024x1024',
                    quality: 'high',
                }),
            }),
        );
    });

    test('downloads URL fallback safely and detects JPEG format', async () => {
        readSecretMock.mockReturnValue('test-key');
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    data: [{ url: 'https://cdn.example.com/generated.jpg' }],
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: new Map(),
                arrayBuffer: async () => jpgBytes.buffer,
            });

        const response = await fetch(`${baseUrl}/orvado/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt: 'a desert skyline',
                model: 'nano-banana-3',
                size: '1024x1024',
            }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            format: 'jpg',
            data: Buffer.from(jpgBytes).toString('base64'),
        });
        expect(fetchMock.mock.calls[1][0]).toBe('https://cdn.example.com/generated.jpg');
        expect(fetchMock.mock.calls[1][1]).toEqual(expect.objectContaining({ redirect: 'manual', agent: expect.anything() }));
    });

    test('returns 500 without forwarding upstream 401 status', async () => {
        readSecretMock.mockReturnValue('bad-key');
        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 401,
            text: async () => 'Invalid API key',
        });

        const response = await fetch(`${baseUrl}/orvado/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt: 'a lighthouse',
                model: 'nano-banana-3',
            }),
        });

        expect(response.status).toBe(500);
        expect(await response.text()).toBe('Invalid API key');
    });
});
