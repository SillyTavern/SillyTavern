import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SentencePieceProcessor } from '@agnai/sentencepiece-js';
import { Tokenizer } from '@agnai/web-tokenizers';
import { TOKEN_COUNT_BATCH_SIZE } from '../public/scripts/constants.js';
import { setConfigFilePath } from '../src/util.js';

const originalCwd = process.cwd();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'st-tokenizers-'));
let count;

beforeAll(async () => {
    process.chdir(fileURLToPath(new URL('../', import.meta.url)));
    setConfigFilePath('default/config.yaml');
    global.DATA_ROOT = dataRoot;
    process.env.SILLYTAVERN_ENABLEDOWNLOADABLETOKENIZERS = 'false';
    const { router } = await import('../src/endpoints/tokenizers.js');
    count = router.stack.find(layer => layer.route?.path === '/openai/count').route.stack.at(-1).handle;
});

afterEach(() => jest.restoreAllMocks());
afterAll(() => {
    process.chdir(originalCwd);
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

async function request(model, body, perMessage = false, includeStatus = false) {
    const query = { model };
    if (perMessage) query.per_message = 'true';
    if (includeStatus) query.include_status = 'true';
    let response;
    const send = value => { response = value; };
    await count({ query, body }, { send, sendStatus: send });
    return response;
}

describe('Chat Completion token counts', () => {
    const messages = [
        { role: 'user', content: 'A first message.' },
        { role: 'assistant', content: '中文和 emoji 🌙', name: 'Alice' },
        { role: 'system', content: '' },
        { role: 'user', content: 'A first message.' },
    ];

    for (const model of ['gpt-4o', 'gpt-3.5-turbo-0301', 'claude', 'llama']) {
        test('preserves the individual counts and order for ' + model, async () => {
            const expected = [];
            for (const message of messages) {
                const result = await request(model, [message]);
                expected.push(result.token_count);
            }
            expect(await request(model, messages, true)).toEqual({ token_counts: expected });
        });
    }

    test('shares a cold SentencePiece load with concurrent and late callers', async () => {
        let start, release;
        const started = new Promise(resolve => { start = resolve; });
        const gate = new Promise(resolve => { release = resolve; });
        const load = SentencePieceProcessor.prototype.load;
        const spy = jest.spyOn(SentencePieceProcessor.prototype, 'load').mockImplementation(async function (path) {
            start();
            await gate;
            return load.call(this, path);
        });

        const first = request('gemma', messages);
        const concurrent = request('gemma', messages);
        await started;
        const late = request('gemma', messages, true);
        release();
        const [single, other, batch] = await Promise.all([first, concurrent, late]);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(single).toEqual({ token_count: expect.any(Number) });
        expect(other).toEqual(single);
        expect(batch).toEqual(await request('gemma', messages, true));
    });

    test('retries a failed SentencePiece load without returning estimates for prefetch', async () => {
        const load = jest.spyOn(SentencePieceProcessor.prototype, 'load').mockRejectedValueOnce(new Error('load failed'));
        const [single, batch] = await Promise.all([request('yi', messages, false, true), request('yi', messages, true, true)]);
        expect(single).toEqual({ token_count: expect.any(Number), estimated: true });
        expect(batch).toEqual({ estimated: true });
        expect(load).toHaveBeenCalledTimes(1);
        expect(await request('yi', messages)).toEqual({ token_count: expect.any(Number) });
        expect(load).toHaveBeenCalledTimes(2);
    });

    test('shares a Web tokenizer load and retries after failure', async () => {
        const load = jest.spyOn(Tokenizer, 'fromJSON').mockRejectedValueOnce(new Error('load failed'));
        const failed = await request('llama3', messages, false, true);
        expect(failed).toEqual({ token_count: expect.any(Number), estimated: true });
        const [first, second] = await Promise.all([request('llama3', messages), request('llama3', messages)]);
        expect(first).toEqual({ token_count: expect.any(Number) });
        expect(second).toEqual(first);
        expect(load).toHaveBeenCalledTimes(2);
    });

    test('marks a substitute tokenizer without changing legacy counts', async () => {
        const local = await request('llama3', messages);
        const batch = await request('llama3', messages, true);
        expect(await request('qwen2', messages)).toEqual(local);
        expect(await request('qwen2', messages, true)).toEqual(batch);
        expect(await request('qwen2', messages, false, true)).toEqual({ ...local, estimated: true, fallback: true });
        expect(await request('qwen2', messages, true, true)).toEqual({ ...batch, estimated: true, fallback: true });
        expect(await request('llama3', messages, true, true)).toEqual({ ...batch, estimated: false });
    });

    test('discards prefetch results if a later message cannot be encoded', async () => {
        const encode = SentencePieceProcessor.prototype.encodeIds;
        jest.spyOn(SentencePieceProcessor.prototype, 'encodeIds')
            .mockImplementationOnce(encode)
            .mockImplementationOnce(() => { throw new Error('encode failed'); });
        expect(await request('mistral', messages, true)).toEqual({ estimated: true });
        expect(await request('mistral', messages, true)).toEqual({ token_counts: messages.map(() => expect.any(Number)) });
    });

    test('reports the count status only when requested and keeps the default response shape', async () => {
        const single = await request('gpt-4o', messages);
        const batch = await request('gpt-4o', messages, true);
        expect(await request('gpt-4o', messages, false, true)).toEqual({ ...single, estimated: false });
        expect(await request('gpt-4o', messages, true, true)).toEqual({ ...batch, estimated: false });
    });

    test('does not mark partial tiktoken counts as exact', async () => {
        const { getTiktokenTokenizer } = await import('../src/endpoints/tokenizers.js');
        const encode = jest.spyOn(getTiktokenTokenizer('gpt-4o'), 'encode').mockImplementation(() => { throw new Error('encode failed'); });
        const single = await request('gpt-4o', [messages[0]], false, true);
        expect(single).toEqual({ token_count: expect.any(Number), estimated: true });
        expect(await request('gpt-4o', [messages[0]])).toEqual({ token_count: single.token_count });
        expect(await request('gpt-4o', messages, true, true)).toEqual({ estimated: true });
        expect(encode).toHaveBeenCalledTimes(3);
    });

    test('preserves the single overhead charge on a legacy request', async () => {
        const message = { role: 'user', content: 'Hello' };
        const single = await request('gpt-4o', [message]);
        expect(await request('gpt-4o', [message, message])).toEqual({ token_count: 2 * single.token_count - 3 });
        expect(await request('gpt-4o', [])).toEqual({ token_count: 3 });
        expect(await request('gpt-4o', [], true)).toEqual({ token_counts: [] });
    });

    test('rejects malformed batches and limits only the per-message mode', async () => {
        const overLimit = Array(TOKEN_COUNT_BATCH_SIZE + 1).fill(messages[0]);
        expect(await request('gpt-4o', overLimit)).toEqual({ token_count: expect.any(Number) });
        expect(await request('gpt-4o', overLimit, true)).toBe(400);
        expect(await request('gpt-4o', messages[0], true)).toBe(400);
        expect(await request('gpt-4o', [messages[0], null], true)).toBe(400);
    });
});
