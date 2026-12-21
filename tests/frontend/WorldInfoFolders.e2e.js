import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('folder view groups entries without changing the flat view', async ({ page }) => {
    await testSetup.awaitST({ page });
    const name = `Folder test ${crypto.randomUUID()}`;
    await page.evaluate(async name => {
        const wi = await import('./scripts/world-info.js');
        const card = { entries: [] };
        for (const [index, title] of ['Rivergate', 'Captain Mira', 'North Watch', 'Elder Rowan', 'Silver Forest', 'The lost crown'].entries()) {
            const entry = { id: index, enabled: true, keys: [title], comment: title, content: '', insertion_order: 100 - index, position: 'before_char' };
            if (index < 5) entry.extensions = { folder: index % 2 ? 'Characters' : 'Locations' };
            card.entries.push(entry);
        }
        await wi.saveWorldInfo(name, wi.convertCharacterBook(card), true);
        await wi.updateWorldInfoList();
        wi.openWorldInfoEditor(name);
    }, name);

    const entries = page.locator('#world_popup_entries_list .world_entry:visible');
    await expect(entries).toHaveCount(6);
    const sort = page.locator('#world_info_sort_order');
    await expect(sort.locator('option[value="15"]')).toHaveCount(1);
    await sort.selectOption('15');
    const characters = page.getByRole('button', { name: 'Characters', exact: true });
    await characters.click();
    await expect(entries).toHaveCount(4);
    await characters.click();
    await expect(entries).toHaveCount(6);

    const last = page.locator('#world_popup_entries_list .world_entry[uid="5"]');
    await last.locator('.inline-drawer-icon').first().click();
    await last.locator('.wi-folder-entry').click();
    await page.locator('dialog[open] .popup-input').fill(' Characters ');
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(page.locator('.wi-folder-toggle')).toHaveCount(2);
    await page.getByRole('button', { name: 'Rename folder' }).first().click();
    await page.locator('dialog[open] .popup-input').fill('People');
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(page.getByRole('button', { name: 'People', exact: true })).toBeVisible();
    const folders = await page.evaluate(async name => {
        const { loadWorldInfo } = await import('./scripts/world-info.js');
        const book = await loadWorldInfo(name);
        return book.originalData.entries.map(entry => entry.extensions.folder);
    }, name);
    expect(folders).toEqual(['Locations', 'People', 'Locations', 'People', 'Locations', 'People']);
    await page.getByRole('button', { name: 'Rename folder' }).first().click();
    await page.locator('dialog[open] .popup-input').fill('');
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(page.getByRole('button', { name: 'Unfiled', exact: true })).toBeVisible();
    await expect(entries).toHaveCount(6);

    await sort.selectOption('0');
    await expect(page.locator('.wi-folder-toggle')).toHaveCount(0);
    await page.evaluate(async name => {
        const { deleteWorldInfo } = await import('./scripts/world-info.js');
        await deleteWorldInfo(name);
    }, name);
});
