import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beforeAll, describe, expect, jest, test } from '@jest/globals';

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
    getConfigValue: (field, defaultValue) => field === 'extensions.models.embedding' ? 'config-model' : defaultValue,
}));
jest.unstable_mockModule('../src/server-directory.js', () => ({ serverDirectory: '/tmp' }));

describe('getPipeline model selection', () => {
    /** @type {typeof import('../src/transformers.js').getPipeline} */
    let getPipeline;
    const task = 'feature-extraction';

    beforeAll(async () => {
        globalThis.DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'st-transformers-test-'));
        ({ getPipeline } = await import('../src/transformers.js'));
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
});
