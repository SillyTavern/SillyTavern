import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('setentryfield switches activation modes without enabling a disabled entry', async ({ page }) => {
    await page.route('**/api/worldinfo/edit', route => route.fulfill({ json: {} }));
    const states = await page.evaluate(async () => {
        const { saveWorldInfo, loadWorldInfo } = await import('./scripts/world-info.js');
        const { executeSlashCommandsWithOptions } = await import('./scripts/slash-commands.js');
        const file = 'activation-test';
        await saveWorldInfo(file, { entries: { 0: { uid: 0, constant: true, vectorized: false, disable: true } } }, true);
        const results = [];
        for (const change of ['vectorized true', 'constant true', 'constant false']) {
            await executeSlashCommandsWithOptions(`/setentryfield file=${file} uid=0 field=${change}`);
            const { constant, vectorized, disable } = (await loadWorldInfo(file)).entries[0];
            results.push([constant, vectorized, disable]);
        }
        return results;
    });
    expect(states).toEqual([[false, true, true], [true, false, true], [false, false, true]]);
});
