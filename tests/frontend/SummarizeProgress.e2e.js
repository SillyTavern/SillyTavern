import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('Summarize now clears progress after a failed request and a successful retry', async ({ page }) => {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.main_api = 'kobold';
        settings.kai_settings = { ...settings.kai_settings, streaming_kobold: false };
        settings.extension_settings.memory = { source: 'main', prompt_builder: 0 };
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });
    await page.evaluate(async () => {
        const { addOneMessage, chat, newAssistantChat, setOnlineStatus } = await import('/script.js');
        await newAssistantChat({ temporary: true });
        for (const isUser of [true, false]) {
            const message = { name: isUser ? 'User' : 'Assistant', is_user: isUser, is_system: false, mes: 'Hello', extra: {} };
            chat.push(message);
            await addOneMessage(message);
        }
        setOnlineStatus('Test');
    });

    await page.locator('#extensions-settings-button .drawer-icon').click();
    await page.locator('#memory_settings .inline-drawer-header').click();
    const button = page.locator('#memory_force_summarize');
    const progress = page.locator('#toast-container .toast-info').filter({ hasText: 'Summarizing chat...' });
    const summary = page.locator('#memory_contents');
    const endpoint = '**/api/backends/kobold/generate';
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const pending = Promise.withResolvers();
    await page.route(endpoint, route => pending.resolve(route), { times: 1 });
    await button.click();
    const request = await pending.promise;
    await expect(progress).toBeVisible();
    await request.fulfill({ status: 500, json: { error: { message: 'Test generation failure' } } });
    await expect(page.locator('.toast-error')).toContainText('Test generation failure');
    await expect(progress).toHaveCount(0);
    await expect(page.locator('.toast-error')).toContainText('Test generation failure');
    await expect(summary).toHaveValue('');

    await page.route(endpoint, route => route.fulfill({ json: { results: [{ text: 'Retry succeeded.' }] } }));
    await button.click();
    await expect(summary).toHaveValue('Retry succeeded.');
    await expect(progress).toHaveCount(0);
    expect(errors).toEqual([]);
});
