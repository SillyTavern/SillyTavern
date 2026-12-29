import path from 'node:path';
import process from 'node:process';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { SentencePieceProcessor } from '@agnai/sentencepiece-js';
import { afterAll, afterEach, beforeAll, expect, jest, test } from '@jest/globals';

const originalCwd = process.cwd();
let router, getWebTokenizer;

beforeAll(async () => {
    // The bundled tokenizer paths are relative to the repository root.
    process.chdir(fileURLToPath(new URL('../', import.meta.url)));
    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(path.resolve('default/config.yaml'));
    ({ router, getWebTokenizer } = await import('../src/endpoints/tokenizers.js'));
});

afterEach(() => jest.restoreAllMocks());
afterAll(() => process.chdir(originalCwd));

async function encode(model) {
    const handler = router.stack.find(layer => layer.route?.path === `/${model}/encode`).route.stack[0].handle;
    return handler({ body: { text: 'Apricot pears and ripe plums 123456' } }, { send: data => data });
}

test('overlapping requests get the same tokens as a loaded SentencePiece model', async () => {
    const load = SentencePieceProcessor.prototype.load;
    let overlapping;
    const spy = jest.spyOn(SentencePieceProcessor.prototype, 'load').mockImplementationOnce(async function (model) {
        overlapping = encode('llama');
        // Let the second request reach the tokenizer before the model is available.
        await setImmediate();
        return load.call(this, model);
    });

    const first = await encode('llama');
    const second = await overlapping;
    const warm = await encode('llama');

    expect(warm.count).toBeGreaterThan(0);
    expect(warm.ids).toHaveLength(warm.count);
    expect(first).toEqual(warm);
    expect(second).toEqual(warm);
    expect(spy).toHaveBeenCalledTimes(1);
});

test('a failed SentencePiece load falls back once and the next request retries', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const load = jest.spyOn(SentencePieceProcessor.prototype, 'load').mockRejectedValueOnce(new Error('load failed'));

    const fallback = await encode('mistral');
    expect(fallback.ids).toEqual([]);
    expect(fallback.count).toBeGreaterThan(0);
    expect(load).toHaveBeenCalledTimes(1);

    const retry = await encode('mistral');
    expect(retry.ids.length).toBeGreaterThan(0);
    expect(retry.chunks).toHaveLength(retry.count);
    expect(load).toHaveBeenCalledTimes(2);
});

test('simultaneous requests share one Web tokenizer per model', async () => {
    const tokenizer = getWebTokenizer('claude');
    const [first, second] = await Promise.all([tokenizer.get(), tokenizer.get()]);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(await tokenizer.get()).toBe(first);
});
