import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const MARK = '<img src=x onerror="window.__hit=(window.__hit||0)+1">';

async function open(page, prepare) {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        const { getCharacters } = await import('/script.js');
        await getCharacters();
    });
    if (prepare) {
        await prepare(page);
    }
    await page.evaluate(async () => {
        const { selectCharacterById } = await import('/script.js');
        await selectCharacterById(0);
    });
}
async function pick(page, id) {
    await page.evaluate((id) => {
        const dd = document.getElementById('char-management-dropdown');
        dd.selectedIndex = [...dd.options].findIndex(o => o.id === id);
        dd.dispatchEvent(new Event('change', { bubbles: true }));
    }, id);
}
const hits = page => page.evaluate(() => window.__hit || 0);

test.describe('Names and links from cards and personas in popups', () => {
    test('autocomplete help is shown as plain text', async ({ page }) => {
        await open(page);
        const text = await page.evaluate(async (mark) => {
            const { AutoCompleteOption } = await import('/scripts/autocomplete/AutoCompleteOption.js');
            const li = new AutoCompleteOption('x').makeItem('k', 'i', true, [], [], 'void', mark + 'hello <b>there</b>');
            await new Promise(r => setTimeout(r, 1000));
            return li.querySelector('.helpContent').textContent;
        }, MARK);
        expect(text).toBe('hello there');
        expect(await hits(page)).toBe(0);
    });

    test('lore import popup shows the book name as text', async ({ page }) => {
        await open(page, async (page) => {
            await page.evaluate(async (mark) => {
                const { characters, unshallowCharacter } = await import('/script.js');
                const { power_user } = await import('/scripts/power-user.js');
                power_user.world_import_dialog = false;
                await unshallowCharacter(0);
                characters[0].data.character_book = { name: 'Book ' + mark, entries: [{ keys: ['a'], content: 'b' }] };
            }, MARK);
        });
        await pick(page, 'import_character_info');
        await expect(page.locator('.popup:visible h3')).toContainText('Book');
        await page.waitForTimeout(800);
        expect(await hits(page)).toBe(0);
        await expect(page.locator('.popup:visible h3')).toContainText(MARK);
    });

    test('source link with a script scheme is not offered', async ({ page }) => {
        await open(page);
        await page.evaluate(async (mark) => {
            const { characters } = await import('/script.js');
            characters[0].data.extensions.source_url = 'javascript:void(0)//' + mark;
        }, MARK);
        await pick(page, 'character_source');
        await page.waitForTimeout(1500);
        expect(await hits(page)).toBe(0);
        await expect(page.locator('.popup:visible')).toHaveCount(0);
    });

    test('source link with https still works', async ({ page }) => {
        await open(page);
        await page.evaluate(async () => {
            const { characters } = await import('/script.js');
            characters[0].data.extensions.source_url = 'https://example.com/card?a=1&b=2';
        });
        await pick(page, 'character_source');
        await expect(page.locator('.popup:visible var')).toHaveText('https://example.com/card?a=1&b=2');
    });

    test('replace popup shows the source as text', async ({ page }) => {
        await open(page);
        await page.evaluate(async (mark) => {
            const { characters } = await import('/script.js');
            characters[0].data.extensions.source_url = 'https://example.com/' + mark;
        }, MARK);
        await pick(page, 'replace_update');
        await expect(page.locator('.popup:visible var')).toBeVisible();
        await page.waitForTimeout(800);
        expect(await hits(page)).toBe(0);
        await expect(page.locator('.popup:visible var')).toHaveText('https://example.com/' + MARK);
    });

    test('persona popup shows the name as text', async ({ page }) => {
        await open(page);
        await page.evaluate(async (mark) => {
            const { power_user } = await import('/scripts/power-user.js');
            const { user_avatar } = await import('/scripts/personas.js');
            power_user.personas[user_avatar] = 'Me ' + mark;
        }, MARK);
        await page.evaluate(() => document.getElementById('persona_duplicate_button').click());
        await expect(page.locator('.popup:visible .popup-content')).toContainText('Me');
        await page.waitForTimeout(800);
        expect(await hits(page)).toBe(0);
        await expect(page.locator('.popup:visible .popup-content')).toContainText(MARK);
    });
});
