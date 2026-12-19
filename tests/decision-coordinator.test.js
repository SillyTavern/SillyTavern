import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { DecisionError, normalizeQuestions } from '../public/scripts/decisions/contract.js';
import { DecisionCoordinator, packQuestions } from '../public/scripts/decisions/coordinator.js';
import { getCompletionCapabilities, getSystemOneCapabilities } from '../public/scripts/decisions/protocols.js';

const ask = count => normalizeQuestions(Object.fromEntries(Array.from({ length: count }, (_, i) => [`entry ${i}`, { type: 'boolean', instruction: `Condition ${i}` }])));
const numberOf = text => Number(text.split(' ')[1]);
const yes = questions => ({ answers: questions.map(() => ({ probability: 1 })), usage: { inputTokens: 10 } });
/** Answers with the number in the question, so that a mix-up shows. */
const even = questions => ({ answers: questions.map(x => ({ probability: numberOf(x.instruction) % 2 ? 0 : 1 })) });
const adapter = (send, limits = {}) => ({ key: 'a', capabilities: getSystemOneCapabilities(limits), send: jest.fn(send) });
const run = (connection, count, extra = {}) => (extra.coordinator ?? new DecisionCoordinator()).run({ adapter: connection, state: 'x', questions: ask(count), timeout: 5000, ...extra });

beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => { }); });
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('requests', () => {
    test('sends one request if everything fits', async () => {
        const connection = adapter(async (_state, questions) => even(questions));
        const { answers, stats } = await run(connection, 500);
        expect(connection.send).toHaveBeenCalledTimes(1);
        expect(stats.requests).toBe(1);
        expect([...answers].every(([id, answer]) => answer.value === (numberOf(id) % 2 === 0))).toBe(true);
    });

    test('keeps answers with their questions, whatever comes back first', async () => {
        let delay = 30;
        const connection = adapter(async (_state, questions) => {
            await new Promise(resolve => setTimeout(resolve, delay -= 5));
            return even(questions);
        }, { questions: 7 });
        const { answers } = await run(connection, 40);
        expect(connection.send).toHaveBeenCalledTimes(6);
        expect([...answers].every(([id, answer]) => answer.value === (numberOf(id) % 2 === 0))).toBe(true);
    });

    test('respects the number of requests at the same time, across calls', async () => {
        let active = 0;
        let most = 0;
        const connection = adapter(async (_state, questions) => {
            most = Math.max(most, ++active);
            await new Promise(resolve => setTimeout(resolve, 5));
            active--;
            return yes(questions);
        }, { questions: 1, concurrent: 2 });
        const coordinator = new DecisionCoordinator();
        const results = await Promise.all([run(connection, 5, { coordinator }), run(connection, 5, { coordinator })]);
        expect(most).toBe(2);
        expect(results.every(x => [...x.answers.values()].every(y => y.value === true))).toBe(true);
    });

    test('packs by size and reports what can never fit', () => {
        const questions = [...ask(20), ...normalizeQuestions({ huge: { type: 'boolean', instruction: 'x'.repeat(9000) } })];
        const { batches, oversized } = packQuestions(questions, 100, { requestTokens: 300, questionTokens: 200, questions: null, concurrent: 1 });
        expect(oversized.map(x => x.id)).toEqual(['huge']);
        expect(batches.length).toBeGreaterThan(1);
        expect(batches.flat()).toHaveLength(20);
    });

    test('a completion gets few questions per request', () => {
        expect(packQuestions(ask(50), 100, getCompletionCapabilities('schema').limits).batches.map(x => x.length)).toEqual([20, 20, 10]);
    });

    test('splits a request the provider finds too large, and only that one', async () => {
        const connection = adapter(async (_state, questions) => {
            if (questions.length > 4) throw new DecisionError('too_large', 'too large');
            return even(questions);
        });
        const { answers, error } = await run(connection, 8);
        expect(connection.send).toHaveBeenCalledTimes(3);
        expect(error).toBeNull();
        expect([0, 1, 2, 3, 4, 5, 6, 7].map(i => answers.get(`entry ${i}`).value)).toEqual([true, false, true, false, true, false, true, false]);
    });
});

describe('failures', () => {
    test('a failed request leaves the answers of the others', async () => {
        const connection = adapter(async (_state, questions) => {
            if (questions[0].id === 'entry 0') throw new DecisionError('provider', 'broken');
            return yes(questions);
        }, { questions: 2 });
        const { answers, error } = await run(connection, 4);
        expect([0, 1, 2, 3].map(i => answers.get(`entry ${i}`).status)).toEqual(['error', 'error', 'ok', 'ok']);
        expect(error.code).toBe('provider');
    });

    test('waits after a rate limit, then asks again', async () => {
        jest.useFakeTimers();
        let calls = 0;
        const connection = adapter(async (_state, questions) => {
            if (++calls < 3) throw new DecisionError('rate_limited', 'slow down', { retryAfter: 1000 });
            return yes(questions);
        });
        const result = run(connection, 1);
        await jest.advanceTimersByTimeAsync(2000);
        const { answers, stats } = await result;
        expect(answers.get('entry 0').value).toBe(true);
        expect(stats).toMatchObject({ requests: 3, retries: 2 });
    });

    test('never waits longer than the time limit, and names the rate limit', async () => {
        jest.useFakeTimers();
        const connection = adapter(async () => { throw new DecisionError('rate_limited', 'slow down', { retryAfter: 60000 }); });
        const result = run(connection, 1, { timeout: 3000 });
        await jest.advanceTimersByTimeAsync(3000);
        expect((await result).error.code).toBe('rate_limited');
        expect(connection.send).toHaveBeenCalledTimes(1);
    });

    test('does not repeat a request with an unclear outcome', async () => {
        const connection = adapter(async () => { throw new Error('socket hang up'); });
        const { error } = await run(connection, 1);
        expect(connection.send).toHaveBeenCalledTimes(1);
        expect(error.message).not.toContain('socket');
    });

    test('a wrong key stops the remaining requests', async () => {
        const connection = adapter(async () => { throw new DecisionError('auth', 'wrong key'); }, { questions: 1, concurrent: 1 });
        const { answers } = await run(connection, 50);
        expect(connection.send).toHaveBeenCalledTimes(1);
        expect([...answers.values()].every(x => x.error.code === 'auth')).toBe(true);
    });

    test('time runs out even if the connection ignores it', async () => {
        jest.useFakeTimers();
        const connection = adapter(async (_state, questions) => {
            await new Promise(resolve => setTimeout(resolve, 5000));
            return yes(questions);
        });
        const result = run(connection, 2, { timeout: 1000 });
        await jest.advanceTimersByTimeAsync(5000);
        const { answers } = await result;
        expect([...answers.values()].map(x => [x.status, x.error.code])).toEqual([['error', 'timeout'], ['error', 'timeout']]);
    });

    test('cancelling ends running and waiting requests, and frees the connection', async () => {
        const controller = new AbortController();
        const coordinator = new DecisionCoordinator();
        const connection = adapter((_state, _questions, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))), { questions: 1, concurrent: 1 });
        const result = run(connection, 3, { coordinator, signal: controller.signal });
        await new Promise(resolve => setTimeout(resolve, 5));
        controller.abort();
        expect([...(await result).answers.values()].every(x => x.status === 'cancelled')).toBe(true);
        expect(connection.send).toHaveBeenCalledTimes(1);

        const next = await run(adapter(async (_state, questions) => yes(questions), { concurrent: 1 }), 1, { coordinator });
        expect(next.answers.get('entry 0').status).toBe('ok');
    });
});

describe('scope', () => {
    test('asks the same question about the same state once within a scope', async () => {
        const connection = adapter(async (_state, questions) => yes(questions));
        const coordinator = new DecisionCoordinator();
        const scope = {};
        await run(connection, 2, { coordinator, scope });
        expect((await run(connection, 2, { coordinator, scope })).stats).toMatchObject({ requests: 0, reused: 2 });
        await run(connection, 2, { coordinator, scope, state: 'changed' });
        await run(connection, 2, { coordinator, scope: {} });
        expect(connection.send).toHaveBeenCalledTimes(3);
    });

    test('does not keep a failure, and tells connections apart', async () => {
        let broken = true;
        const coordinator = new DecisionCoordinator();
        const scope = {};
        const first = adapter(async (_state, questions) => {
            if (broken) throw new DecisionError('provider', 'broken');
            return yes(questions);
        });
        await run(first, 1, { coordinator, scope });
        broken = false;
        expect((await run(first, 1, { coordinator, scope })).answers.get('entry 0').status).toBe('ok');
        const second = { ...adapter(async (_state, questions) => yes(questions)), key: 'b' };
        await run(second, 1, { coordinator, scope });
        expect(second.send).toHaveBeenCalledTimes(1);
    });
});
