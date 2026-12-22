import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.use({ locale: 'de-DE' });

test('top bar drawer buttons have the same accessible names as their localized tooltips', async ({ page }) => {
    // Onboarding pauses startup before the drawer icons get their button roles.
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.settings = JSON.stringify({ ...JSON.parse(data.settings), firstRun: false });
        await route.fulfill({ response, json: data });
    });
    await testSetup.awaitST({ page });

    const icons = page.locator('#top-settings-holder .drawer-icon');
    await expect(icons.first()).toHaveRole('button');
    for (const icon of await icons.all()) {
        const tooltip = await icon.evaluate(element => element.closest('[title]').getAttribute('title'));
        await expect(icon).toHaveAccessibleName(tooltip);
    }
});
