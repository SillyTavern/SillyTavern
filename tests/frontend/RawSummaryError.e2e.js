import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

for (const builder of ['raw_blocking', 'raw_non_blocking', 'default']) {
    test(`Summarize now shows one Kobold error with the ${builder} prompt builder`, async ({ page }) => {
        await page.route('**/api/settings/get', async route => {
            const response = await route.fetch();
            const data = await response.json();
            const settings = JSON.parse(data.settings);
            Object.assign(settings, { firstRun: false, main_api: 'kobold' });
            settings.kai_settings = { ...settings.kai_settings, streaming_kobold: false };
            settings.extension_settings.memory = { source: 'main', promptInterval: 0 };
            await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
        });
        await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
        await testSetup.awaitST({ page });
        await page.waitForFunction(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
        });
        await page.evaluate(async () => {
            const { newAssistantChat, setOnlineStatus } = await import('/script.js');
            await newAssistantChat({ temporary: true });
            const { executeSlashCommandsWithOptions } = window.SillyTavern.getContext();
            await executeSlashCommandsWithOptions('/send Hello | /sendas name=Assistant Hi');
            setOnlineStatus('Test');
        });

        await page.locator('#extensions-settings-button .drawer-icon').click();
        await page.locator('#memory_settings .inline-drawer-header').click();
        await page.locator('#summarySettingsBlockToggle').click();
        await page.locator(`input#memory_prompt_builder_${builder}`).check();

        const message = 'Cannot generate <b>summary</b>';
        const endpoint = '**/api/backends/kobold/generate';
        await page.route(endpoint, route => route.fulfill({ status: 400, json: { error: { message } } }), { times: 1 });
        const button = page.locator('#memory_force_summarize');
        await button.click();
        const errors = page.locator('#toast-container .toast-error');
        await expect(errors).toHaveCount(1);
        await expect(errors.locator('.toast-message')).toHaveText(message);
        await expect(page.locator('#memory_contents')).toHaveValue('');

        await page.route(endpoint, route => route.fulfill({ json: { results: [{ text: 'Recovered.' }] } }));
        await button.click();
        await expect(page.locator('#memory_contents')).toHaveValue('Recovered.');
    });
}
