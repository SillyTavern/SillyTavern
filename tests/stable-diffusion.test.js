import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const fetchMock = jest.fn();
const readSecretMock = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({
    readSecret: readSecretMock,
    SECRET_KEYS: { AIMLAPI: 'api_key_aimlapi' },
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

describe('AIMLAPI dimension normalization and retry', () => {
    let normalizeAimlapiDimensions;
    let parseAimlapiMinAreaError;
    let upscaleAimlapiPayloadForMinArea;

    beforeAll(async () => {
        ({
            normalizeAimlapiDimensions,
            parseAimlapiMinAreaError,
            upscaleAimlapiPayloadForMinArea,
        } = await import('../src/endpoints/stable-diffusion.js'));
    });

    test('upscales square 512x512 to meet 921600 pixel minimum area', () => {
        const result = normalizeAimlapiDimensions(512, 512, { minArea: 921600 });
        expect(result).toEqual({ width: 960, height: 960 });
        expect(result.width * result.height).toBeGreaterThanOrEqual(921600);
    });

    test('upscales portrait 512x768 proportionally to multiples of 32', () => {
        const result = normalizeAimlapiDimensions(512, 768, { minArea: 921600 });
        expect(result).toEqual({ width: 800, height: 1184 });
        expect(result.width % 32).toBe(0);
        expect(result.height % 32).toBe(0);
        expect(result.width * result.height).toBeGreaterThanOrEqual(921600);
    });

    test('extracts minimum area from AIMLAPI 400 error JSON and ignores unrelated errors', () => {
        const aimlapiError = JSON.stringify({
            title: 'Bad Request',
            status: 400,
            message: 'The parameter `size` specified in the request are not valid: image area must be at least 921600 pixels. Request id: vEZzmPZad_lDjpMJPh7lY',
        });
        expect(parseAimlapiMinAreaError(aimlapiError)).toBe(921600);
        expect(parseAimlapiMinAreaError('Invalid API key')).toBeNull();
    });

    test('upscales object size, string WxH size, and object image_size payloads', () => {
        const objSize = upscaleAimlapiPayloadForMinArea({ model: 'aimlapi/seedream-5.5-uncensored', size: { width: 512, height: 512 } }, 921600);
        expect(objSize.changed).toBe(true);
        expect(objSize.updatedPayload.size).toEqual({ width: 960, height: 960 });

        const strSize = upscaleAimlapiPayloadForMinArea({ model: 'some-model', size: '512x512' }, 921600);
        expect(strSize.changed).toBe(true);
        expect(strSize.updatedPayload.size).toBe('960x960');

        const imageSize = upscaleAimlapiPayloadForMinArea({ model: 'bytedance/seedream-4.0', image_size: { width: 512, height: 768 } }, 921600);
        expect(imageSize.changed).toBe(true);
        expect(imageSize.updatedPayload.image_size).toEqual({ width: 800, height: 1184 });
    });
});

describe('AIMLAPI Seedream watermark handling', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;

    beforeAll(async () => {
        const { default: express } = await import('express');
        const { router } = await import('../src/endpoints/stable-diffusion.js');
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = /** @type {any} */ ({ directories: {} });
            next();
        });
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
        readSecretMock.mockReset();
        readSecretMock.mockReturnValue('test-aimlapi-key');
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ data: [{ b64_json: 'AQID' }] }),
        });
    });

    test('sets watermark: false by default for aimlapi/seedream models', async () => {
        const response = await fetch(`${baseUrl}/aimlapi/generate-image`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'aimlapi/seedream-5.5-uncensored', prompt: 'test', width: 1024, height: 1024 }),
        });

        expect(response.status).toBe(200);
        const [, options] = fetchMock.mock.calls[0];
        const sentBody = JSON.parse(options.body);
        expect(sentBody.watermark).toBe(false);
    });

    test('sets watermark: false by default for bytedance seedream models', async () => {
        const response = await fetch(`${baseUrl}/aimlapi/generate-image`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'bytedance/seedream-4.0', prompt: 'test', width: 1024, height: 1024 }),
        });

        expect(response.status).toBe(200);
        const [, options] = fetchMock.mock.calls[0];
        const sentBody = JSON.parse(options.body);
        expect(sentBody.watermark).toBe(false);
    });

    test('preserves explicit watermark: true for seedream models', async () => {
        const response = await fetch(`${baseUrl}/aimlapi/generate-image`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'bytedance/seedream-4.0', prompt: 'test', watermark: true }),
        });

        expect(response.status).toBe(200);
        const [, options] = fetchMock.mock.calls[0];
        const sentBody = JSON.parse(options.body);
        expect(sentBody.watermark).toBe(true);
    });

    test('does not add watermark field for non-seedream models', async () => {
        const response = await fetch(`${baseUrl}/aimlapi/generate-image`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'flux-pro', prompt: 'test', width: 1024, height: 1024 }),
        });

        expect(response.status).toBe(200);
        const [, options] = fetchMock.mock.calls[0];
        const sentBody = JSON.parse(options.body);
        expect(sentBody.watermark).toBeUndefined();
    });
});
