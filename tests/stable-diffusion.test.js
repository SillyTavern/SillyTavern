import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const fetchMock = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({
    readSecret: jest.fn(),
    SECRET_KEYS: {},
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

    test.each([
        ['portrait+ink_00001_.png', 'portraits'],
        ['portrait_00001_.png', 'ink+watercolor/水彩'],
        ['portrait 1_00001_.png', 'portraits'],
    ])('fetches ComfyUI output %s in %s', async (filename, subfolder) => {
        const { default: express } = await import('express');
        const upstream = express();
        const image = Buffer.from([1, 2, 3]);
        let viewQuery;

        upstream.post('/prompt', (_req, res) => res.json({ prompt_id: 'test-prompt' }));
        upstream.get('/history/test-prompt', (_req, res) => res.json({
            'test-prompt': {
                status: { status_str: 'success' },
                outputs: { 1: { images: [{ filename, subfolder, type: 'output' }] } },
            },
        }));
        upstream.get('/view', (req, res) => {
            viewQuery = req.query;
            if (req.query.filename !== filename || req.query.subfolder !== subfolder || req.query.type !== 'output') {
                return res.sendStatus(404);
            }
            return res.type('png').send(image);
        });

        const upstreamServer = upstream.listen(0, '127.0.0.1');
        await new Promise(resolve => upstreamServer.once('listening', resolve));
        const upstreamUrl = `http://127.0.0.1:${upstreamServer.address().port}`;

        // Exercise real HTTP and let the backend decode the query parameters
        // just as ComfyUI does when looking up the saved image.
        fetchMock.mockImplementation((...args) => global.fetch(...args));

        try {
            const response = await fetch(`${baseUrl}/comfy/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: upstreamUrl, prompt: '{}' }),
            });

            expect(viewQuery).toEqual({ filename, subfolder, type: 'output' });
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ format: 'png', data: 'AQID' });
        } finally {
            await new Promise((resolve, reject) => upstreamServer.close(error => error ? reject(error) : resolve()));
        }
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
