import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const NAME = 'STAGE_REPRO_DUPLICATE';
const COPY_NAME = `${NAME}_COPY`;

test.describe('Duplicate character', () => {
    test.beforeEach(testSetup.awaitST);

    for (const newName of [COPY_NAME, NAME]) {
        test(`names the copy ${newName}`, async ({ page }) => {
            const avatar = await page.evaluate(async (name) => {
                const { getCharacters, getRequestHeaders } = await import('./script.js');
                const response = await fetch('/api/characters/create', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ ch_name: name }),
                });
                await getCharacters();
                return await response.text();
            }, NAME);

            const duplicated = page.evaluate(async (avatar) => {
                const { characters, duplicateCharacter, deleteCharacter } = await import('./script.js');
                const copy = await duplicateCharacter({ avatar });
                const names = [avatar, copy].map(x => characters.find(c => c.avatar === x)?.name);
                await deleteCharacter([avatar, copy], { deleteChats: true });
                return names;
            }, avatar);

            const popup = page.locator('dialog.popup[open]').filter({ hasText: 'duplicate this character' });
            await expect(popup.locator('.popup-input')).toHaveValue(NAME);
            await popup.locator('.popup-input').fill(newName);
            await popup.locator('.popup-button-ok').click();

            expect(await duplicated).toEqual([NAME, newName]);
        });
    }
});
