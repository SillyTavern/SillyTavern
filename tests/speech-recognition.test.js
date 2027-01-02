import { once } from 'node:events';
import { afterAll, beforeAll, expect, jest, test } from '@jest/globals';
import express from 'express';
import wavefile from 'wavefile';

const recognize = jest.fn(async () => ({ text: 'hello' }));
const load = jest.fn(async (_task, _model) => recognize);
jest.unstable_mockModule('../src/transformers.js', () => ({
    getPipeline: load,
    withPipeline: async (task, run, model) => run(await load(task, model)),
}));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({ readSecret: jest.fn(), SECRET_KEYS: {} }));

let server;
let url;
const wav = new wavefile.WaveFile();
wav.fromScratch(1, 16000, '16', [0, 1, 0, -1]);
const body = JSON.stringify({ audio: wav.toDataURI(), model: 'Xenova/whisper-medium.en', lang: 'en' });

beforeAll(async () => {
    const { router } = await import('../src/endpoints/speech.js');
    const app = express();
    app.use(express.json());
    app.use('/api/speech', router);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
        throw new Error('Expected a TCP address');
    }
    url = `http://127.0.0.1:${address.port}/api/speech/recognize`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

function transcribe() {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
}

test('returns the transcription from the selected model', async () => {
    const response = await transcribe();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'hello' });
    expect(load).toHaveBeenCalledWith('automatic-speech-recognition', 'Xenova/whisper-medium.en');
});

test('suggests restarting when inference fails after a model switch', async () => {
    recognize.mockRejectedValueOnce(new RangeError('offset is out of bounds'));
    const response = await transcribe();
    expect(response.status).toBe(500);
    expect(response.statusText).toBe('Local transcription failed. Restart SillyTavern and retry.');
    expect(await response.text()).toBe(response.statusText);
});

test.each([
    ['Unsupported model type: whisper', load, 'Could not load the local Whisper model'],
    ['failed to call OrtRun(). error code = 6.', recognize, 'Local transcription failed. Try a smaller model.'],
    ['private path /home/user/model', recognize, 'Internal Server Error'],
])('reports a safe error for %s', async (cause, operation, message) => {
    operation.mockRejectedValueOnce(new Error(cause));
    const response = await transcribe();
    expect(response.status).toBe(500);
    expect(response.statusText).toBe(message);
    expect(await response.text()).toBe(message);
});
