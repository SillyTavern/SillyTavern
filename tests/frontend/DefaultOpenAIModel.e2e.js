import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('a fresh profile selects a non-deprecated OpenAI model', async ({ page }) => {
    const settings = JSON.parse(readFileSync(new URL('../../default/content/settings.json', import.meta.url), 'utf8'));
    settings.firstRun = false;
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    await testSetup.awaitST({ page });

    const selectedModel = page.locator('#model_openai_select option:checked');
    await expect(selectedModel).toHaveCount(1);
    await expect(selectedModel).not.toHaveText(/deprecated/i);
});
