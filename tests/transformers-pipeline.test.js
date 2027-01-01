import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import wavefile from 'wavefile';

import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';

const pipelineMock = jest.fn(async (task, model) => {
    if (model === 'bad-model') {
        throw new Error('load failed');
    }
    return { model, dispose: jest.fn(async () => {}) };
});

jest.unstable_mockModule('sillytavern-transformers', () => ({
    pipeline: pipelineMock,
    env: { backends: { onnx: { wasm: {} } } },
    RawImage: class {},
}));
jest.unstable_mockModule('../src/util.js', () => ({
    forwardFetchResponse: jest.fn(),
    getConfigValue: (field, defaultValue) => field === 'extensions.models.embedding' ? 'config-model' : defaultValue,
}));
jest.unstable_mockModule('../src/server-directory.js', () => ({ serverDirectory: '/tmp' }));
jest.unstable_mockModule('../src/endpoints/secrets.js', () => ({ readSecret: jest.fn(), SECRET_KEYS: {} }));

describe('getPipeline model selection', () => {
    /** @type {typeof import('../src/transformers.js').getPipeline} */
    let getPipeline;
    const task = 'feature-extraction';
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'st-transformers-test-'));

    beforeAll(async () => {
        global.DATA_ROOT = dataRoot;
        ({ getPipeline } = await import('../src/transformers.js'));
    });

    afterAll(() => {
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });

    test('omitted, null, and blank forceModel use the configured model; a failed load does not cache a disposed pipeline', async () => {
        const configured = await getPipeline(task);
        expect(configured.model).toBe('config-model');

        const custom = await getPipeline(task, 'custom-model');
        expect(custom.model).toBe('custom-model');
        expect(configured.dispose).toHaveBeenCalledTimes(1);

        // Omitting forceModel must switch back to the configured model,
        // not keep serving the previously forced one.
        const backToConfigured = await getPipeline(task);
        expect(backToConfigured.model).toBe('config-model');
        expect(custom.dispose).toHaveBeenCalledTimes(1);

        // null (e.g. JSON {"model": null}) and blank values mean "configured
        // model" too, so they reuse the loaded pipeline without a reload.
        const loadsBefore = pipelineMock.mock.calls.length;
        await expect(getPipeline(task, null)).resolves.toBe(backToConfigured);
        await expect(getPipeline(task, '   ')).resolves.toBe(backToConfigured);
        expect(pipelineMock.mock.calls.length).toBe(loadsBefore);
        expect(backToConfigured.dispose).not.toHaveBeenCalled();

        // A failed model switch must not leave the disposed pipeline cached:
        // the next call re-initializes instead of returning the dead session.
        await expect(getPipeline(task, 'bad-model')).rejects.toThrow('load failed');
        expect(backToConfigured.dispose).toHaveBeenCalledTimes(1);
        const recovered = await getPipeline(task);
        expect(recovered).not.toBe(backToConfigured);
        expect(recovered.model).toBe('config-model');
    });

    test('concurrent requests share one cold load and one failed switch, then retry', async () => {
        const caption = 'image-to-text';
        pipelineMock.mockClear();
        const [first, second] = await Promise.all([getPipeline(caption), getPipeline(caption, ' ')]);
        expect(pipelineMock).toHaveBeenCalledTimes(1);
        expect(second).toBe(first);

        const failures = await Promise.allSettled([getPipeline(caption, 'bad-model'), getPipeline(caption, 'bad-model')]);
        expect(failures).toEqual(Array(2).fill({ status: 'rejected', reason: new Error('load failed') }));
        expect(pipelineMock).toHaveBeenCalledTimes(2);
        expect(first.dispose).toHaveBeenCalledTimes(1);
        await expect(getPipeline(caption)).resolves.not.toBe(first);
        expect(pipelineMock).toHaveBeenCalledTimes(3);
    });

    test('a speech model switch waits for both recognitions without blocking other tasks', async () => {
        const { router } = await import('../src/endpoints/speech.js');
        const wav = new wavefile.WaveFile();
        wav.fromScratch(1, 16000, '16', [0, 1, 0]);
        const audio = wav.toDataURI();
        const recognize = model => new Promise((resolve, reject) => {
            Reflect.apply(router, null, [{ method: 'POST', url: '/recognize', body: { model, audio } }, { json: resolve, sendStatus: reject }, reject]);
        });

        const finish = [];
        const pipe = Object.assign(jest.fn(() => new Promise(resolve => finish.push(resolve))), { model: 'A', dispose: jest.fn(async () => {}) });
        pipelineMock.mockResolvedValueOnce(pipe);
        const first = recognize('A');
        await setImmediate();
        const second = recognize('A');
        await setImmediate();
        expect(pipe).toHaveBeenCalledTimes(2);

        await expect(getPipeline('text-classification', 'other')).resolves.toMatchObject({ model: 'other' });
        const next = Object.assign(jest.fn(async () => ({ text: 'new' })), { model: 'B', dispose: jest.fn(async () => {}) });
        pipelineMock.mockResolvedValueOnce(next);
        const switched = recognize('B');
        await setImmediate();
        expect(pipe.dispose).not.toHaveBeenCalled();
        finish[1]({ text: 'second' });
        await expect(second).resolves.toEqual({ text: 'second' });
        expect(pipe.dispose).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
        finish[0]({ text: 'first' });
        await expect(first).resolves.toEqual({ text: 'first' });
        await expect(switched).resolves.toEqual({ text: 'new' });
        expect(pipe.dispose).toHaveBeenCalledTimes(1);
    });
});
