import { describe, expect, jest, test } from '@jest/globals';
import { ConditionChecks, DECISION_MODES, getDecisionMode } from '../public/scripts/extensions/decision-models/conditions.js';

const entry = (uid, decisionCondition = `condition ${uid}`, other = {}) => ({ world: 'Book', uid, decisionMode: DECISION_MODES.DECISION, decisionCondition, ...other });

/** Answers yes if the question contains "yes" */
function createEvaluate(changes = () => ({})) {
    return jest.fn(async (state, questions) => ({
        requests: 1,
        model: 'test',
        usage: { inputTokens: 10, outputTokens: 1 },
        answers: Object.fromEntries(Object.entries(questions).map(([id, x]) => [id, { type: 'boolean', status: 'ok', value: x.instruction.includes('yes'), probability: x.instruction.includes('yes') ? 0.9 : 0.1 }])),
        ...changes(state, questions),
    }));
}

const create = (evaluate, options = {}) => new ConditionChecks({ evaluate, timeout: 1000, maxRequests: 50, ...options });

describe('mode of an entry', () => {
    test('is off without the field', () => {
        expect(getDecisionMode({})).toBe('off');
        expect(getDecisionMode({ decisionMode: '' })).toBe('off');
    });

    test('is not guessed for an unknown value', () => {
        expect(getDecisionMode({ decisionMode: 'always' })).toBeNull();
    });
});

describe('checks of one scan', () => {
    test('puts all conditions about the same state into one request', async () => {
        const evaluate = createEvaluate();
        const checks = create(evaluate, { threshold: 0.7 });
        const entries = [entry(1, 'yes a'), entry(2, 'no b'), entry(3, 'yes c')];
        const met = await checks.run(entries, () => ({ messages: ['Hi'] }));
        expect([...met]).toEqual([entries[0], entries[2]]);
        expect(evaluate).toHaveBeenCalledTimes(1);
        expect(evaluate.mock.calls[0][0]).toEqual({ messages: ['Hi'] });
        expect(Object.values(evaluate.mock.calls[0][1]).map(x => x.threshold)).toEqual([0.7, 0.7, 0.7]);
    });

    test('asks separately for different states, and once for the same condition', async () => {
        const evaluate = createEvaluate();
        const entries = [entry(1, 'yes'), entry(2, 'yes'), entry(3, 'yes')];
        const met = await create(evaluate).run(entries, x => ({ messages: [x.uid === 3 ? 'other' : 'same'] }));
        expect(met.size).toBe(3);
        expect(evaluate.mock.calls.map(x => Object.keys(x[1]).length)).toEqual([1, 1]);
    });

    test('asks again only when the state changed', async () => {
        const evaluate = createEvaluate();
        const checks = create(evaluate);
        const entries = [entry(1, 'no')];
        await checks.run(entries, () => ({ messages: ['a'] }));
        await checks.run(entries, () => ({ messages: ['a'] }));
        expect(evaluate).toHaveBeenCalledTimes(1);
        await checks.run(entries, () => ({ messages: ['a'], active_lore: ['b'] }));
        expect(evaluate).toHaveBeenCalledTimes(2);
    });

    test('asks nothing in a preview, and runs no macros', async () => {
        const evaluate = createEvaluate();
        const substitute = jest.fn(x => x);
        const checks = create(evaluate, { isDryRun: true, substitute });
        const entries = [entry(1, 'yes')];
        expect((await checks.run(entries, () => ({ messages: ['a'] }))).size).toBe(0);
        expect(evaluate).not.toHaveBeenCalled();
        expect(substitute).not.toHaveBeenCalled();
        expect(checks.getReport(entries, () => false).entries[0].error.code).toBe('dry_run');
    });

    test('a missing answer is unresolved, and not a no', async () => {
        const evaluate = createEvaluate(() => ({ answers: { c0: { type: 'boolean', status: 'ok', value: true }, c1: { type: 'boolean', status: 'error', error: { code: 'invalid_response', message: 'Missing' } } } }));
        const checks = create(evaluate);
        const entries = [entry(1), entry(2)];
        expect([...await checks.run(entries, () => ({ messages: ['a'] }))]).toEqual([entries[0]]);
        expect(checks.getReport(entries, () => true)).toMatchObject({ met: 1, notMet: 0, unresolved: 1, activated: 1, error: { code: 'invalid_response' } });
    });

    test('does not keep asking a connection that is down', async () => {
        const error = { code: 'network', message: 'Down' };
        const evaluate = createEvaluate(() => ({ answers: { c0: { type: 'boolean', status: 'error', error } }, error }));
        const checks = create(evaluate);
        const entries = [entry(1)];
        await checks.run(entries, () => ({ messages: ['a'] }));
        await checks.run(entries, () => ({ messages: ['b'] }));
        expect(evaluate).toHaveBeenCalledTimes(1);
    });

    test('keeps to the most requests, and says so', async () => {
        const evaluate = createEvaluate();
        const checks = create(evaluate, { maxRequests: 2 });
        const entries = [1, 2, 3, 4].map(x => entry(x, 'yes'));
        expect([...await checks.run(entries, x => ({ messages: [x.uid] }))]).toEqual(entries.slice(0, 2));
        expect(checks.getReport(entries, () => true)).toMatchObject({ met: 2, unresolved: 2, requests: 2, error: { code: 'request_limit' } });
    });

    test('a faulty condition does not affect the others', async () => {
        const checks = create(createEvaluate());
        const entries = [entry(1, '  '), entry(2, 'x'.repeat(20000)), entry(3, undefined, { decisionCondition: { a: 1 } }), entry(4, 'yes')];
        expect([...await checks.run(entries, () => ({ messages: ['a'] }))]).toEqual([entries[3]]);
        expect(checks.getReport(entries, () => true).entries.map(x => x.error?.code)).toEqual(['no_condition', 'too_large', 'no_condition', undefined]);
    });

    test('nothing to judge by means not met, without a request', async () => {
        const evaluate = createEvaluate();
        const checks = create(evaluate);
        const entries = [entry(1, 'yes')];
        expect((await checks.run(entries, () => null)).size).toBe(0);
        expect(evaluate).not.toHaveBeenCalled();
        expect(checks.getReport(entries, () => false).notMet).toBe(1);
    });

    test('counts every entry exactly once', async () => {
        const checks = create(createEvaluate());
        const entries = [entry(1, 'yes'), entry(2, 'no'), entry(3), entry(4), { uid: 5 }];
        checks.skip(entries[2]);
        await checks.run(entries.slice(0, 2), () => ({ messages: ['a'] }));
        expect(checks.getReport(entries, () => false)).toMatchObject({ total: 4, filtered: 1, byKeyword: 1, met: 1, notMet: 1, unresolved: 0, activated: 0, steps: 1, requests: 1, usage: { inputTokens: 10, outputTokens: 1 } });
    });
});
