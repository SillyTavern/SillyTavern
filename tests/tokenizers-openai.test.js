import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { TOKEN_COUNT_BATCH_SIZE } from '../public/scripts/constants.js';
import { setConfigFilePath } from '../src/util.js';

const originalCwd = process.cwd();
let count;

beforeAll(async () => {
    process.chdir(fileURLToPath(new URL('../', import.meta.url)));
    setConfigFilePath('default/config.yaml');
    const { router } = await import('../src/endpoints/tokenizers.js');
    count = router.stack.find(layer => layer.route?.path === '/openai/count').route.stack.at(-1).handle;
});

afterAll(() => process.chdir(originalCwd));

async function request(model, body, perMessage = false) {
    const query = perMessage ? { model, per_message: 'true' } : { model };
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
