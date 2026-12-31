import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('a slow settings save does not prompt during a forced chat recovery reload', async ({ page }) => {
    const dialogs = [];
    page.on('dialog', async dialog => {
        dialogs.push(dialog.type());
        await dialog.accept();
    });
    // Stop at the next document and hold the recovery save past the reload deadline.
    await page.route(page.url(), route => route.fulfill({ contentType: 'text/html', body: '<p>Reloaded</p>' }));
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/api/settings/save', async route => {
        await pending;
        await route.abort();
    });
    try {
        await page.evaluate(async () => {
            const { reloadAfterChatLoadError } = await import('/script.js');
            void reloadAfterChatLoadError(new Error('Test chat load failure'));
        });
        const request = page.waitForRequest('**/api/settings/save');
        await page.locator('.popup:popover-open .popup-button-ok, dialog[open] .popup-button-ok').click();
        await request;
        await expect(page.getByText('Reloaded', { exact: true })).toBeVisible();
        expect(dialogs).toEqual([]);
    } finally {
        release();
    }
});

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
