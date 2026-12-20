import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const WAITING = { done: false, faulted: false, is_possible: true, queue_position: 2, generations: [] };
const DONE = { ...WAITING, done: true, generations: [{ text: 'The lamp is lit.', worker_name: 'Test worker', model: 'test-model' }] };
const UNKNOWN = { message: 'Request with ID task-1 not found.' };

test.describe('AI Horde replies', () => {
    test.beforeEach(testSetup.goST);

    test('waits on when status checks fail', async ({ page }) => {
        const checks = await mockHorde(page, [WAITING, 'offline', 500, UNKNOWN, WAITING, DONE]);

        expect(await generate(page)).toBe('The lamp is lit.');
        expect(checks.count).toBe(6);
    });

    test('counts only failed checks in a row', async ({ page }) => {
        const failures = Array(20).fill('offline');
        await mockHorde(page, [...failures, WAITING, ...failures, DONE]);

        expect(await generate(page)).toBe('The lamp is lit.');
    });

    for (const [name, answer, error] of [['the server is gone', 500, 'Internal Server Error'], ['Horde no longer knows the request', UNKNOWN, UNKNOWN.message]]) {
        test(`gives up when ${name}`, async ({ page }) => {
            const checks = await mockHorde(page, [WAITING, ...Array(40).fill(answer)]);

            expect(await generate(page)).toBe(`Error: Failed to get task status: ${error}`);
            expect(checks.count).toBe(25);
        });
    }

    test('can be stopped while checks fail', async ({ page }) => {
        let cancelled = 0;
        await page.route('**/api/horde/cancel-task', route => { cancelled++; return route.fulfill({ json: {} }); });
        await mockHorde(page, Array(40).fill('offline'));

        expect(await generate(page, { stopAfter: 10000 })).toBe('Error: Request aborted');
        // The cancel request is sent without waiting for it
        await expect.poll(() => cancelled).toBe(1);
    });
});

/** Answers the status checks in this order: a Horde status, an HTTP error code, or no connection. */
async function mockHorde(page, answers) {
    const checks = { count: 0 };
    await page.route('**/api/horde/text-models', route => route.fulfill({ json: [{ name: 'test-model', performance: 1, count: 1, queued: 0, eta: 0 }] }));
    await page.route('**/api/horde/generate-text', route => route.fulfill({ json: { id: 'task-1' } }));
    await page.route('**/api/horde/task-status', route => {
        const answer = answers[checks.count++];
        if (answer === 'offline') return route.abort('internetdisconnected');
        return typeof answer === 'number' ? route.fulfill({ status: answer }) : route.fulfill({ json: answer });
    });
    return checks;
}

/** The reply's text, or the error. The waits between the checks are skipped. */
async function generate(page, { stopAfter = 0 } = {}) {
    return await page.evaluate(async (stopAfter) => {
        const { generateHorde, getHordeModels, horde_settings } = await import('/scripts/horde.js');
        await getHordeModels(true);
        horde_settings.models = ['test-model'];
        const controller = new AbortController();
        const { setTimeout } = window;
        let waited = 0;
        window.setTimeout = (callback, ms = 0, ...args) => {
            if (ms !== 2500) return setTimeout(callback, ms, ...args);
            waited += ms;
            if (stopAfter && waited >= stopAfter) controller.abort();
            return setTimeout(callback, 0, ...args);
        };
        try {
            return (await generateHorde('Hello', {}, controller.signal, false)).text;
        } catch (error) {
            return String(error);
        } finally {
            window.setTimeout = setTimeout;
        }
    }, stopAfter);
}
