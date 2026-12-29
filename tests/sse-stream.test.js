import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ power_user: {} }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({ delay: jest.fn() }));

const { default: EventSourceStream } = await import('../public/scripts/sse-stream.js');

async function readEvents(input) {
    const stream = new Response(input).body.pipeThrough(new EventSourceStream());
    const data = [];
    for await (const event of stream) {
        data.push(event.data);
    }
    return data;
}

describe('EventSourceStream at stream close', () => {
    test('delivers complete JSON without a final blank line', async () => {
        expect(await readEvents('data: {"text":"end"}\n')).toEqual(['{"text":"end"}']);
    });

    test('delivers [DONE] without a trailing newline', async () => {
        expect(await readEvents('data: [DONE]')).toEqual(['[DONE]']);
    });

    test('drops truncated JSON and preserves earlier events', async () => {
        expect(await readEvents('data: {"text":"ok"}\n\ndata: {"text":')).toEqual(['{"text":"ok"}']);
    });

    test('leaves blank-line-terminated non-JSON events unchanged', async () => {
        expect(await readEvents('data: plain text\n\n')).toEqual(['plain text']);
    });

    test('replaces an event that was cut off with the reason', async () => {
        const reason = 'event: connection_dropped\ndata: {"error":{"message":"dropped"}}\n\n';

        expect(await readEvents(`data: {"text":"ok"}\n\ndata: {"te\n${reason}`)).toEqual(['{"text":"ok"}', '{"error":{"message":"dropped"}}']);
        expect(await readEvents(`data: {"text":"ok"}\n\n\n${reason}`)).toEqual(['{"text":"ok"}', '{"error":{"message":"dropped"}}']);
    });
});
