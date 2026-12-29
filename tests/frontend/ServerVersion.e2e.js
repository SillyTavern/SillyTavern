import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('the page and the ping report the same startup version', async ({ page }) => {
    const version = page.waitForResponse(response => new URL(response.url()).pathname === '/version');
    await testSetup.awaitST({ page });
    const startup = await (await version).headerValue('X-ST-Server-Version');
    expect(startup).toBeTruthy();
    const ping = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ping');
    expect(await page.evaluate(async () => (await import('/script.js')).pingServer())).toBe(true);
    expect(await (await ping).headerValue('X-ST-Server-Version')).toBe(startup);
});

async function openPage(page, startup = '1.20.2/abcdef012') {
    await page.route('**/version', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const headers = startup ? { 'X-ST-Server-Version': startup } : {};
        await route.fulfill({ headers, json: { ...data, pkgVersion: '1.20.2', gitBranch: 'staging', gitRevision: 'abcdef012' } });
    });
    await testSetup.awaitST({ page });
}

test('a checkout before page load does not signal a change until the server runs that revision', async ({ page }) => {
    let running = '1.20.2/1234567';
    await openPage(page, running);
    await expect(page.locator('#version_display')).toContainText('abcdef012');
    await page.route('**/api/ping', route => route.fulfill({ status: 204, headers: { 'X-ST-Server-Version': running } }));
    const ping = () => page.evaluate(async () => (await import('/script.js')).pingServer());
    const notice = page.locator('#server_version_notice');
    expect(await ping()).toBe(true);
    await expect(notice).toHaveJSProperty('hidden', true);
    running = '1.20.2/abcdef012';
    expect(await ping()).toBe(true);
    await expect(notice).toHaveJSProperty('hidden', false);
});

test('a missing initial header does not fall back to the checkout', async ({ page }) => {
    await openPage(page, null);
    await page.route('**/api/ping', route => route.fulfill({ status: 204, headers: { 'X-ST-Server-Version': '1.21.0' } }));
    expect(await page.evaluate(async () => (await import('/script.js')).pingServer())).toBe(true);
    await expect(page.locator('#server_version_notice')).toHaveJSProperty('hidden', true);
});

test('a different server revision informs once without blocking pings or losing the draft', async ({ page }) => {
    await openPage(page);
    const notice = page.locator('#server_version_notice');
    const editor = await page.locator('#send_textarea').elementHandle();
    await editor.evaluate(input => {
        input.value = 'Unsent draft';
        input.setSelectionRange(1, 4);
    });

    let version = '1.20.2/abcdef0';
    await page.route('**/api/ping', route => route.fulfill({ status: 204, headers: { 'X-ST-Server-Version': version } }));
    const ping = () => page.evaluate(async () => (await import('/script.js')).pingServer());
    expect(await ping()).toBe(true);
    await expect(notice).toBeHidden();
    version = '1.20.2/1234567';
    expect(await ping()).toBe(true);
    expect(await ping()).toBe(true);
    await expect(notice).toHaveJSProperty('hidden', false);
    await expect(page.locator('.toast-info .toast-title').filter({ hasText: await notice.textContent() })).toHaveCount(1);
    expect(await editor.evaluate(input => [input.isConnected, input.value, input.selectionStart, input.selectionEnd])).toEqual([true, 'Unsent draft', 1, 4]);

    version = '1.20.2';
    expect(await ping()).toBe(true);
    await expect(notice).toHaveJSProperty('hidden', false);
    version = '1.20.2/abcdef012';
    expect(await ping()).toBe(true);
    await expect(notice).toHaveJSProperty('hidden', true);
});

test('failed pings, missing metadata and malformed headers do not signal an update', async ({ page }) => {
    await openPage(page);
    const ping = () => page.evaluate(async () => (await import('/script.js')).pingServer());
    const notice = page.locator('#server_version_notice');
    for (const [status, version] of [[503, '1.21.0'], [204, ''], [204, 'not a version'], [204, '1.20.3bad'], [204, '1.20.2'], [204, '1.20.3, 1.20.2']]) {
        await page.route('**/api/ping', route => route.fulfill({
            status,
            headers: version ? { 'X-ST-Server-Version': version } : {},
        }), { times: 1 });
        expect(await ping()).toBe(status === 204);
        await expect(notice).toHaveJSProperty('hidden', true);
    }
});
