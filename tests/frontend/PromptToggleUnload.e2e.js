import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('a prompt toggle guards unload before and during the settings save', async ({ page }) => {
    await page.evaluate(async () => {
        (await import('/script.js')).changeMainAPI('openai');
        let stops = 0;
        Object.defineProperty(window, 'speechSynthesis', { value: { cancel: () => stops++, get stops() { return stops; } } });
    });
    const toggle = page.locator('#completion_prompt_manager_list .prompt-manager-toggle-action').first();
    await expect(toggle).toBeAttached();
    const blocked = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    await expect.poll(blocked).toBe(false);

    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/api/settings/save', async route => {
        await pending;
        await route.fulfill({ json: { result: 'ok' } });
    });
    const request = page.waitForRequest('**/api/settings/save');
    try {
        // Dispatch in the same task, before the debounce timer can fire.
        const queued = await toggle.evaluate(element => {
            element.click();
            return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
        });
        await request;
        expect(queued).toBe(true);
        expect(await blocked()).toBe(true);
        expect(await page.evaluate(() => window.speechSynthesis.stops)).toBe(0);
    } finally {
        release();
    }
    await expect.poll(blocked).toBe(false);
    expect(await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
        return window.speechSynthesis.stops;
    })).toBe(1);
});
