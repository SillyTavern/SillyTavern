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

test('setentryfield can disable, enable and reset inherited World Info options', async ({ page }) => {
    await page.route('**/api/worldinfo/edit', route => route.fulfill({ json: {} }));
    const states = await page.evaluate(async () => {
        const { saveWorldInfo, loadWorldInfo, createWorldInfoEntry } = await import('./scripts/world-info.js');
        const { executeSlashCommandsWithOptions } = await import('./scripts/slash-commands.js');
        const file = 'inherited-options-test';
        const data = { entries: {} };
        const { uid } = createWorldInfoEntry(file, data);
        await saveWorldInfo(file, data, true);

        const results = {};
        for (const field of ['caseSensitive', 'matchWholeWords', 'useGroupScoring']) {
            results[field] = [];
            for (const value of ['false', 'true', 'null']) {
                await executeSlashCommandsWithOptions(`/setentryfield file=${file} uid=${uid} field=${field} ${value}`);
                results[field].push((await loadWorldInfo(file)).entries[uid][field]);
            }
        }
        return results;
    });

    expect(states).toEqual({
        caseSensitive: [false, true, null],
        matchWholeWords: [false, true, null],
        useGroupScoring: [false, true, null],
    });
});
