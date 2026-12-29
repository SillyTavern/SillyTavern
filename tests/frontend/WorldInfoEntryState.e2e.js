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

test('World Info commands only refresh the lorebook selected in the editor', async ({ page }) => {
    await page.route('**/api/settings/get', route => route.fulfill({ json: { world_names: ['Alpha', 'Beta'] } }));
    await page.route('**/api/worldinfo/edit', route => route.fulfill({ json: {} }));
    const result = await page.evaluate(async () => {
        const { saveWorldInfo, loadWorldInfo, updateWorldInfoList } = await import('./scripts/world-info.js');
        const { executeSlashCommandsWithOptions } = await import('./scripts/slash-commands.js');
        await updateWorldInfoList();
        await saveWorldInfo('Alpha', { entries: {} }, true);

        const editor = $('#world_editor_select');
        const changes = [];
        editor.on('change', () => changes.push(editor.val()));
        editor.val('');
        const { pipe: uid } = await executeSlashCommandsWithOptions('/createentry file=Alpha key=fruit Orange');
        const afterCreate = editor.val();

        editor.val('');
        await executeSlashCommandsWithOptions(`/setentryfield file=Alpha uid=${uid} Apple`);
        const afterEdit = editor.val();
        const content = (await loadWorldInfo('Alpha')).entries[uid].content;

        editor.val('1');
        await executeSlashCommandsWithOptions(`/setentryfield file=Alpha uid=${uid} Pear`);
        const otherBook = editor.val();
        editor.val('0');
        await executeSlashCommandsWithOptions(`/setentryfield file=Alpha uid=${uid} Plum`);
        return { afterCreate, afterEdit, content, otherBook, changes };
    });

    expect(result).toEqual({ afterCreate: '', afterEdit: '', content: 'Apple', otherBook: '1', changes: ['0'] });
});
