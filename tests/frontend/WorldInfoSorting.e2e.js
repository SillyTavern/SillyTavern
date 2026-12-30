import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('Apply Current Sorting opens when the initial order would go below zero', async ({ page }) => {
    const entries = Object.fromEntries(Array.from({ length: 102 }, (_, uid) => [uid, { uid }]));
    await page.route('**/api/worldinfo/get', route => route.fulfill({ json: { entries } }));
    await page.locator('#WIDrawerIcon').click();
    await page.evaluate(async () => {
        const { showWorldEditor } = await import('./scripts/world-info.js');
        await showWorldEditor('sorting-test');
    });

    await page.locator('#world_apply_current_sorting').click();
    const warning = page.locator('dialog[open] .info-block.warning');
    await expect(warning).toBeVisible();
    await page.locator('#wi_sort_start').fill('101');
    await expect(warning).toBeHidden();
    await page.locator('#wi_sort_start').fill('100');
    await expect(warning).toBeVisible();
});
