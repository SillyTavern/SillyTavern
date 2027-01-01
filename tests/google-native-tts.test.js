/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const fetchMock = jest.fn();
jest.unstable_mockModule('node-fetch', () => ({ default: fetchMock }));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({
    readSecret: () => 'test-api-key',
    SECRET_KEYS: { MAKERSUITE: 'makersuite', VERTEXAI: 'vertexai' },
}));

const { router } = await import('../src/endpoints/google.js');
const { resolveGoogleTtsModel } = await import('../public/scripts/extensions/tts/google-native-models.js');
const { handle } = router.stack.find(layer => layer.route?.path === '/generate-native-tts').route.stack[0];
const { handle: listVoices } = router.stack.find(layer => layer.route?.path === '/list-native-voices').route.stack[0];

const text = 'Good morning!';
const voice = 'Kore';
const pcm = Buffer.from([0, 0, 42, 0]);
const wav = Buffer.alloc(48);
wav.write('RIFF');
wav.write('WAVE', 8);

function mockAudio(mimeType, audio) {
    fetchMock.mockResolvedValue({
        ok: true,
        json: async () => ({
            candidates: [{ content: { parts: [{ inlineData: { mimeType, data: audio.toString('base64') } }] } }],
        }),
    });
}

function generate(body) {
    const response = {
        setHeader: jest.fn(),
        send: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
    };
    return handle({ body: { text, voice, ...body }, user: { directories: {} } }, response).then(() => response);
}

beforeEach(() => {
    fetchMock.mockReset();
});

describe('native Google speech model migration', () => {
    test.each([
        [undefined, 'gemini-3.8-flash-lite-tts'],
        ['', 'gemini-3.8-flash-lite-tts'],
        ['gemini-3.1-flash-tts-preview', 'gemini-3.8-flash-lite-tts'],
        ['gemini-2.5-flash-preview-tts', 'gemini-3.8-flash-lite-tts'],
        ['gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts'],
        ['gemini-3.8-flash-tts', 'gemini-3.8-flash-tts'],
        ['future-model', 'future-model'],
    ])('sends %s as %s to the Gemini Developer API', async (model, expected) => {
        mockAudio('audio/wav', wav);

        const response = await generate({ model, api: 'makersuite' });
        expect(resolveGoogleTtsModel(model, 'makersuite', '')).toBe(expected);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, options] = fetchMock.mock.calls[0];
        expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${expected}:generateContent`);
        expect(options.headers['x-goog-api-key']).toBe('test-api-key');
        expect(JSON.parse(options.body)).toEqual({
            contents: [{ role: 'user', parts: [{ text }] }],
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
            },
        });
        expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'audio/wav');
        expect(response.send).toHaveBeenCalledWith(wav);
    });

    test.each([
        [undefined, 'gemini-3.1-flash-tts-preview'],
        ['gemini-2.5-pro-preview-tts', 'gemini-2.5-pro-preview-tts'],
        ['proxy-tts', 'proxy-tts'],
    ])('keeps proxy model %s as %s and plays its raw PCM', async (model, expected) => {
        mockAudio('audio/L16;rate=24000', pcm);

        const response = await generate({ model, api: 'makersuite', reverse_proxy: 'https://proxy.example', proxy_password: 'test-proxy-key' });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, options] = fetchMock.mock.calls[0];
        expect(url).toBe(`https://proxy.example/v1beta/models/${expected}:generateContent`);
        expect(options.headers['x-goog-api-key']).toBe('test-proxy-key');
        expect(JSON.parse(options.body).safetySettings).toBeDefined();
        expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'audio/wav');
        const [payload] = response.send.mock.calls[0];
        expect(payload.toString('ascii', 0, 4)).toBe('RIFF');
        expect(payload.readUInt32LE(24)).toBe(24000);
        expect(payload.subarray(44)).toEqual(pcm);
    });

    test('does not remap a Vertex model pin', async () => {
        mockAudio('audio/wav', wav);

        const model = 'gemini-3.1-flash-tts-preview';
        await generate({ model, api: 'vertexai', vertexai_auth_mode: 'express' });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(`https://us-central1-aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`);
    });
});

describe('native Google voice library', () => {
    async function list(body) {
        const response = { json: jest.fn(), sendStatus: jest.fn() };
        await listVoices({ body, user: { directories: {} } }, response);
        return response.json.mock.calls[0][0];
    }

    test('adds every library page without renaming built-in voices', async () => {
        const pages = [
            {
                next_page_token: 'next',
                voices: [
                    { id: 'voice_1', type: 'prompted', display_name: 'Kore' },
                    { id: 'Callirrhoe', type: 'prebuilt', display_name: 'Callirrhoe', gender: 'female' },
                ],
            },
            { voices: [{ id: 'library-voice', type: 'prebuilt', display_name: 'Marie', language_code: 'fr-FR' }] },
        ];
        pages.forEach(page => fetchMock.mockResolvedValueOnce({ ok: true, json: async () => page }));

        const { voices } = await list({ api: 'makersuite' });

        expect(fetchMock.mock.calls[1][0]).toContain('page_token=next');
        expect(voices).toHaveLength(32);
        expect(voices.find(x => x.voice_id === 'Callirhoe')).toMatchObject({ name: 'Callirhoe', gender: 'female' });
        expect(voices.slice(30)).toMatchObject([
            { name: 'Kore (voice_1)', voice_id: 'voice_1' },
            { name: 'Marie', voice_id: 'library-voice', lang: 'fr-FR' },
        ]);
    });

    test('returns built-in voices when the library fails', async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 403, statusText: 'Forbidden', text: async () => '' });

        const result = await list({ api: 'makersuite' });

        expect(result.voices).toHaveLength(30);
        expect(result.library_error).toBe(true);
    });

    test('does not ask a proxy for the library', async () => {
        const result = await list({ api: 'makersuite', reverse_proxy: 'https://proxy.example' });

        expect(result.voices).toHaveLength(30);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('sends a library voice by ID', async () => {
        mockAudio('audio/wav', wav);

        await generate({ api: 'makersuite', voice: 'voice_1' });

        expect(JSON.parse(fetchMock.mock.calls[0][1].body).generationConfig.speechConfig.voiceConfig).toEqual({ voice: 'voice_1' });
    });
});
