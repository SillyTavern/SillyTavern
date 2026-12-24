import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('Raw Last Message stays in the image menu without an unused prompt editor', async ({ page }) => {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.extension_settings.sd.prompts = { 3: 'Saved raw template', 4: 'Last message template' };
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response, json: data });
    });
    await testSetup.awaitST({ page });

    await expect(page.locator('#sd_raw_last')).toHaveAttribute('data-value', 'raw_last');
    await expect(page.locator('#sd_prompt_4')).toHaveValue('Last message template');
    await expect(page.locator('#sd_prompt_3, label[for="sd_prompt_3"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.SillyTavern.getContext().extensionSettings.sd.prompts[3])).toBe('Saved raw template');
});
