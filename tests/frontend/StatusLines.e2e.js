import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Status lines', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        // New data starts with the welcome window in front of everything
        await page.waitForFunction(() => document.querySelector('dialog[open]') || SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
        const welcome = page.locator('dialog[open] .popup-button-ok');
        if (await welcome.count()) await welcome.click();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
    });

    test('should show, update, run and remove a line', async ({ page }) => {
        await page.evaluate(() => {
            const { statusLines, eventSource, eventTypes } = SillyTavern.getContext();
            window.calls = [];
            eventSource.on(eventTypes.STATUS_LINES_CHANGED, () => window.calls.push('changed'));
            statusLines.set('test:task', { label: 'Tasks', text: 'Find the <b>key</b>', icon: 'fa-key', run: () => window.calls.push('first') });
            statusLines.set('test:clock', { label: 'Clock', text: 'Day 3' });
        });
        const lines = page.locator('#status_lines > *');
        await expect(lines).toHaveText(['Find the <b>key</b>', 'Day 3']);
        await expect(lines.first()).toHaveAttribute('title', 'Tasks: Find the <b>key</b>');

        await page.evaluate(() => {
            const { statusLines } = SillyTavern.getContext();
            const second = { label: 'Tasks', text: 'Open the door', run: () => window.calls.push('second') };
            statusLines.set('test:task', second);
            statusLines.set('test:task', { ...second });
        });
        await expect(lines).toHaveText(['Open the door', 'Day 3']);
        await lines.first().click();
        await lines.first().press('Enter');
        await lines.last().click();

        const listed = await page.evaluate(() => {
            const { statusLines } = SillyTavern.getContext();
            const result = statusLines.list().map(line => ({ ...line, run: typeof line.run }));
            statusLines.remove('test:task');
            statusLines.remove('test:task');
            statusLines.remove('test:clock');
            return result;
        });
        expect(listed).toEqual([
            { id: 'test:task', label: 'Tasks', text: 'Open the door', icon: 'fa-puzzle-piece', run: 'function' },
            { id: 'test:clock', label: 'Clock', text: 'Day 3', icon: 'fa-puzzle-piece', run: 'object' },
        ]);
        await expect(page.locator('#status_lines')).toBeHidden();
        expect(await page.evaluate(() => window.calls)).toEqual(['changed', 'changed', 'changed', 'second', 'second', 'changed', 'changed']);
    });

    test('should keep a long text on one line and leave the chat input on the page', async ({ page }) => {
        await page.setViewportSize({ width: 375, height: 667 });
        await page.evaluate(() => {
            for (let i = 0; i < 30; i++) {
                SillyTavern.getContext().statusLines.set(`test:${i}`, { label: 'Long', text: 'A very long task '.repeat(20) });
            }
        });
        const line = await page.locator('.status_line').first().boundingBox();
        expect(line.height).toBeLessThan(40);
        expect(line.width).toBeLessThanOrEqual(375);
        await expect(page.locator('#send_textarea')).toBeInViewport();
        expect((await page.locator('#chat').boundingBox()).height).toBeGreaterThan(200);
    });

    test('should refuse an incomplete line', async ({ page }) => {
        const errors = await page.evaluate(() => {
            const { statusLines } = SillyTavern.getContext();
            const valid = { label: 'Test', text: 'Text' };
            return [['', valid], ['test:label', { ...valid, label: '' }], ['test:text', { ...valid, text: '' }], ['test:run', { ...valid, run: 'x' }]].map(([id, line]) => {
                try {
                    statusLines.set(id, line);
                    return null;
                } catch (error) {
                    return error.message;
                }
            });
        });
        expect(errors).toEqual([
            'A status line needs an ID.',
            'A status line needs a label.',
            'A status line needs a text. Remove it to show nothing.',
            'The run of a status line has to be a function.',
        ]);
    });
});
