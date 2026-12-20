import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('imports card files and returns the new avatars', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const name = `Card import test ${Date.now()}`;
        const card = new File([JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, first_mes: 'Hello.', tags: [] } })], 'card.json', { type: 'application/json' });
        const broken = new File(['not a card'], 'broken.json', { type: 'application/json' });
        const other = new File(['text'], 'notes.txt', { type: 'text/plain' });

        const avatars = await SillyTavern.getContext().characterCards.import([other, broken, card]);
        const names = avatars.map(avatar => SillyTavern.getContext().characters.find(x => x.avatar === avatar)?.name);

        const { deleteCharacter } = await import('./script.js');
        await deleteCharacter(avatars, { deleteChats: true });
        return { names, expected: name };
    });

    expect(result.names).toEqual([result.expected]);
});
