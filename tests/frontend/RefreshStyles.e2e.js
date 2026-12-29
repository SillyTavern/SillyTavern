import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('refreshes styles in place without replacing the editor', async ({ page }) => {
    await page.route('**/css/user.css?*', route => route.fulfill({
        contentType: 'text/css',
        body: ':root { --refresh-test: loaded; }',
    }));
    const editor = await page.locator('#send_textarea').elementHandle();
    await editor.evaluate(input => {
        input.value = 'Unsent draft';
        input.setSelectionRange(2, 6);
    });
    await page.locator('#refresh_styles').evaluate(button => button.click());
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--refresh-test').trim())).toBe('loaded');
    expect(await editor.evaluate(input => [input.isConnected, input.value, input.selectionStart, input.selectionEnd])).toEqual([true, 'Unsent draft', 2, 6]);
});

test('keeps the original links on error and allows retry', async ({ page }) => {
    const original = await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.map(link => link.href));
    const button = page.locator('#refresh_styles');
    await page.route('**/style.css?*', route => route.abort(), { times: 1 });
    await button.evaluate(button => button.click());
    await expect(page.locator('#toast-container .toast-error')).toBeVisible();
    await expect(button).toBeEnabled();
    expect(await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.map(link => link.href))).toEqual(original);
    await button.evaluate(button => button.click());
    await expect(page.locator('link[rel="stylesheet"][href*="style.css?"]')).toHaveCount(1);
    await expect(button).toBeEnabled();
    await expect(page.locator('link[rel="stylesheet"]')).toHaveCount(original.length);
});

test('discards a delayed refresh if the original stylesheet changed', async ({ page }) => {
    const button = page.locator('#refresh_styles');
    const sheet = page.locator('link[href="css/user.css"]');
    let hold;
    const pending = new Promise(resolve => hold = resolve);
    await page.route('**/css/user.css?*', route => hold(route), { times: 1 });
    await button.evaluate(button => button.click());
    const route = await pending;
    await expect(button).toBeDisabled();
    await sheet.evaluate(link => link.href = 'css/user.css?theme=updated');
    await route.fulfill({ contentType: 'text/css', body: ':root { --stale: yes; }' });
    await expect(button).toBeEnabled();
    await expect(page.locator('link[href="css/user.css?theme=updated"]')).toHaveCount(1);
    await expect(page.locator('link[media="not all"]')).toHaveCount(0);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--stale'))).toBe('');
});
