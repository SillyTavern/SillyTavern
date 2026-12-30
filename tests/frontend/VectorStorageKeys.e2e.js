import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('Vector Storage opens the llama.cpp key manager without switching connections', async ({ page }) => {
    const settings = JSON.parse(readFileSync(new URL('../../default/content/settings.json', import.meta.url), 'utf8'));
    settings.firstRun = false;
    settings.main_api = 'openai';
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: {} }));
    await page.route('**/api/secrets/read', route => route.fulfill({ json: {} }));
    await testSetup.awaitST({ page });

    await page.locator('#extensions-settings-button .drawer-toggle').click();
    await page.locator('.vectors_settings .inline-drawer-toggle').click();
    await page.locator('#vectors_source').selectOption('llamacpp');
    await page.locator('#vector_altEndpointUrl_enabled').check();

    const manageKeys = page.locator('#llamacpp_vectorsModel .manage-api-keys');
    await expect(manageKeys).toBeVisible();
    await manageKeys.click();
    await expect(page.locator('dialog[open] .secretKeyManagerInfo code')).toHaveText('api_key_llamacpp');
    await expect(page.locator('#main_api')).toHaveValue('openai');
});
