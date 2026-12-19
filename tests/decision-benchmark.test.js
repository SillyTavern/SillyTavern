import { readFile } from 'node:fs/promises';
import { describe, expect, test } from '@jest/globals';
import { compareThresholds, getReliability, percentile, scoreAnswers, summarizeTimes } from './benchmarks/decisions/metrics.js';

describe('numbers of the decision benchmark', () => {
    test('a missing answer counts as missed, and an unclear label is not scored', () => {
        const score = scoreAnswers([
            { expected: true, actual: true },
            { expected: true, actual: null },
            { expected: true, actual: false },
            { expected: false, actual: true },
            { expected: false, actual: false },
            { expected: null, actual: true },
        ]);
        expect(score).toMatchObject({ scored: 5, notScored: 1, unresolved: 1, precision: 0.5, recall: 0.333, f1: 0.4, falseActivationRate: 0.5 });
    });

    test('thresholds and reliability use reported likelihoods only', () => {
        const judgements = [{ expected: true, actual: true, probability: 0.9 }, { expected: false, actual: true, probability: 0.6 }, { expected: true, actual: true }];
        expect(compareThresholds(judgements, [0.5, 0.8]).map(x => x.precision)).toEqual([0.5, 1]);
        expect(compareThresholds([{ expected: true, actual: true }], [0.5])).toEqual([]);
        expect(getReliability(judgements)).toEqual([{ from: 0.6, to: 0.8, count: 1, reported: 0.6, actual: 0 }, { from: 0.8, to: 1, count: 1, reported: 0.9, actual: 1 }]);
    });

    test('a percentile needs enough measurements', () => {
        expect(percentile([4, 1, 3, 2], 0.5)).toBe(2);
        expect(summarizeTimes([1, 2, 3])).toEqual({ count: 3, p50: 2, p95: null, p99: null, max: 3 });
        expect(summarizeTimes(Array.from({ length: 20 }, (_, i) => i + 1)).p95).toBe(19);
    });

    test('every scene has labels that can be used', async () => {
        const scenes = JSON.parse(await readFile(new URL('./benchmarks/decisions/scenes.json', import.meta.url), 'utf8'));
        expect(new Set(scenes.map(x => x.id)).size).toBe(scenes.length);
        for (const { messages, conditions } of scenes) {
            expect(messages.length).toBeGreaterThan(0);
            expect(new Set(conditions.map(x => x.text)).size).toBe(conditions.length);
            expect(conditions.every(x => [true, false, null].includes(x.expected) && x.kind)).toBe(true);
        }
    });
});
