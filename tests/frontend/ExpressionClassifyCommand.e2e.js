import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * Runs `/classify` while no Classifier API is selected in the settings.
 * @param {import('@playwright/test').Page} page
 * @param {string} command
 * @returns {Promise<{ result: string, requests: number }>}
 */
async function classify(page, command) {
    let requests = 0;
    await page.route('**/api/extra/classify', route => {
        requests++;
        return route.fulfill({ json: { classification: [{ label: 'joy', score: 0.9 }] } });
    });
    const result = await page.evaluate(async (command) => {
        const { extension_settings } = await import('./scripts/extensions.js');
        extension_settings.expressions.api = 99;
        return (await SillyTavern.getContext().executeSlashCommandsWithOptions(command)).pipe;
    }, command);
    return { result, requests };
}

test.describe('/classify', () => {
    test.beforeEach(testSetup.awaitST);

    test('api=local uses the local classifier, whatever is selected', async ({ page }) => {
        expect(await classify(page, '/classify api=local filter=false What a wonderful day!')).toEqual({ result: 'joy', requests: 1 });
    });

    test('without api it uses the selected one', async ({ page }) => {
        expect(await classify(page, '/classify filter=false What a wonderful day!')).toEqual({ result: '', requests: 0 });
    });
});
