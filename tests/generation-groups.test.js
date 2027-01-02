import { describe, expect, test } from '@jest/globals';
import { acquireGenerationGroup, getGenerationGroup, runInGenerationGroup } from '../public/scripts/util/generation-groups.js';

describe('Generation groups', () => {
    test('only explicit provider assignments participate', () => {
        const settings = { generation_groups: { comfy: 'A', other: 'X' } };
        expect(getGenerationGroup({}, 'comfy')).toBe('');
        expect(getGenerationGroup(settings, 'comfy')).toBe('A');
        expect(getGenerationGroup(settings, 'other')).toBe('');
        expect(getGenerationGroup(settings, 'missing')).toBe('');
    });

    test('aborting an owner does not release work still in progress', async () => {
        const controller = new AbortController();
        const release = await acquireGenerationGroup('A', controller.signal);
        const started = [];
        const second = acquireGenerationGroup('A').then(done => {
            started.push(2);
            return done;
        });
        controller.abort();
        await expect(acquireGenerationGroup('A', controller.signal)).rejects.toBe(controller.signal.reason);
        const independent = await acquireGenerationGroup('B');
        independent();
        expect(started).toEqual([]);
        release();
        const finish = await second;
        const third = acquireGenerationGroup('A').then(unlock => {
            started.push(3);
            return unlock();
        });
        release();
        await Promise.resolve();
        expect(started).toEqual([2]);
        finish();
        await third;
        expect(started).toEqual([2, 3]);
    });

    test('each queue matches FIFO order with cancellations and one active job per group', async () => {
        const active = new Set();
        const expected = {};
        const actual = {};
        const jobs = Array.from({ length: 256 }, (_, i) => {
            const group = 'ABCD'[i % 4];
            const controller = new AbortController();
            const pending = acquireGenerationGroup(group, controller.signal);
            if (i > 3 && i % 5 === 0) {
                controller.abort();
                return pending.catch(error => error === controller.signal.reason);
            }
            expected[group] ??= [];
            expected[group].push(i);
            return pending.then(async release => {
                expect(active.has(group)).toBe(false);
                active.add(group);
                actual[group] ??= [];
                actual[group].push(i);
                await Promise.resolve();
                active.delete(group);
                return release();
            });
        });
        const results = await Promise.all(jobs);
        expect(results.filter(Boolean)).toHaveLength(51);
        expect(actual).toEqual(expected);
        expect(active.size).toBe(0);
    });

    test('a late backend rejection releases the group after the caller stops', async () => {
        const controller = new AbortController();
        const backend = new AbortController();
        const image = runInGenerationGroup('A', controller.signal, () => new Promise((_, reject) => {
            backend.signal.addEventListener('abort', () => reject(backend.signal.reason));
            controller.abort('stopped');
        }));
        await expect(image).rejects.toBe('stopped');
        let acquired = false;
        const next = acquireGenerationGroup('A').then(release => {
            acquired = true;
            return release();
        });
        await Promise.resolve();
        expect(acquired).toBe(false);
        backend.abort();
        await next;
        expect(acquired).toBe(true);
    });
});
