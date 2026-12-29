import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const MOBILE_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

test.describe('Search in long lists on mobile', () => {
    test.use({ userAgent: MOBILE_USER_AGENT, viewport: { width: 412, height: 839 }, hasTouch: true });
    test.beforeEach(testSetup.awaitST);

    const popup = (/** @type {import('@playwright/test').Page} */ page) => page.locator('dialog.popup[open]:has(.select_search_list)');

    async function addSelect(page, multiple) {
        await page.evaluate(async (multiple) => {
            const { addSelectSearchButton } = await import('./scripts/utils.js');
            const select = $('<select id="test_select">').prop('multiple', multiple);
            select.append(new Option('Placeholder', ''), new Option('Crème', 'a', true, true), new Option('Castle', 'b'), new Option('Dragon', 'c'));
            select.on('change', () => select.attr('data-changes', Number(select.attr('data-changes') ?? 0) + 1));
            $('<div style="position: fixed; top: 0; z-index: 9999">').append(select).appendTo('body');
            addSelectSearchButton(select);
        }, multiple);
        await page.locator('.select_search_wrapper:has(#test_select) .menu_button').click();
    }

    test('adds the button to the lorebook and Horde model lists', async ({ page }) => {
        for (const id of ['world_info', 'world_editor_select', 'horde_model']) {
            await expect(page.locator(`.select_search_wrapper:has(> #${id}) > .menu_button`)).toHaveCount(1);
        }
    });

    test('filters a multiple select and keeps the hidden choices', async ({ page }) => {
        await addSelect(page, true);
        await expect(popup(page).locator('label')).toHaveText(['Crème', 'Castle', 'Dragon']);

        await popup(page).getByRole('searchbox').fill('DRAG');
        await expect(popup(page).locator('label:visible')).toHaveText(['Dragon']);
        await popup(page).getByLabel('Dragon').check();
        await popup(page).locator('.popup-button-ok').click();

        await expect(page.locator('#test_select')).toHaveValues(['a', 'c']);
        await expect(page.locator('#test_select')).toHaveAttribute('data-changes', '1');
    });

    test('ignores accents and picks one option in a single select', async ({ page }) => {
        await addSelect(page, false);
        await popup(page).getByRole('searchbox').fill('creme');
        await expect(popup(page).locator('label:visible')).toHaveText(['Crème']);
        await popup(page).getByRole('searchbox').fill('');
        await popup(page).getByLabel('Castle').check();
        await popup(page).locator('.popup-button-ok').click();
        await expect(page.locator('#test_select')).toHaveValue('b');
    });

    for (const multiple of [true, false]) {
        test(`does not report a change when the choice is the same (multiple: ${multiple})`, async ({ page }) => {
            await addSelect(page, multiple);
            await popup(page).locator('.popup-button-ok').click();
            await expect(popup(page)).toHaveCount(0);
            await expect(page.locator('#test_select')).not.toHaveAttribute('data-changes');
        });
    }

    test('keeps the choice of a list that loads while the popup is open', async ({ page }) => {
        await page.evaluate(() => $('body').append('<select id="test_select" multiple></select>'));
        await page.evaluate(async () => (await import('./scripts/utils.js')).addSelectSearchButton($('#test_select')));
        await page.evaluate(() => $('.select_search_wrapper:has(#test_select) .menu_button').trigger('click'));
        await expect(popup(page)).toBeVisible();
        await page.evaluate(() => $('#test_select').append(new Option('Saved', 'saved', true, true)));
        await popup(page).locator('.popup-button-ok').click();
        await expect(popup(page)).toHaveCount(0);
        await expect(page.locator('#test_select')).toHaveValues(['saved']);
    });

    test('changes nothing when cancelled', async ({ page }) => {
        await addSelect(page, true);
        await popup(page).getByLabel('Dragon').check();
        await popup(page).locator('.popup-button-cancel').click();
        await expect(popup(page)).toHaveCount(0);
        await expect(page.locator('#test_select')).toHaveValues(['a']);
        await expect(page.locator('#test_select')).not.toHaveAttribute('data-changes');
    });
});

test('keeps the searchable dropdowns on desktop', async ({ page }) => {
    await testSetup.awaitST({ page });
    await expect(page.locator('.select_search_wrapper')).toHaveCount(0);
    await expect(page.locator('#world_info + .select2-container')).toHaveCount(1);
});
