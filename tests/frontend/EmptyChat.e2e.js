import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const NOTICE = 'No messages, only chat details';

test.describe('A chat without messages', () => {
    const name = `Quiet ${Date.now()}`;
    let avatar;

    // Firefox only tells which attribute the text is from
    const getHint = page => page.locator('#chat').evaluate(chat => getComputedStyle(chat, '::before').content === 'none' ? 'none' : chat.dataset.emptyHint);
    const create = (page, route, body) => page.evaluate(async ({ route, body }) => {
        const { getRequestHeaders, getCharacters } = await import('./script.js');
        const response = await fetch(route, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        const result = await response.text();
        await getCharacters();
        return result;
    }, { route, body });

    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
        avatar = await create(page, '/api/characters/create', { ch_name: name, first_mes: '' });
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(async () => (await import('./script.js')).closeCurrentChat());
        await create(page, '/api/characters/delete', { avatar_url: avatar, delete_chats: true });
    });

    test('says why it is empty, until there is a message', async ({ page }) => {
        expect(await getHint(page), 'no chat is open').toBe('none');
        await page.evaluate(async avatar => {
            const { characters, selectCharacterById } = await import('./script.js');
            await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
        }, avatar);
        await expect.poll(() => getHint(page)).toContain('This chat has no messages.');

        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/send Hello'));
        await expect(page.locator('#chat .mes')).toHaveCount(1);
        expect(await getHint(page)).toBe('none');
        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/cut 0'));
        await expect.poll(() => getHint(page), 'all messages were deleted').toContain('This chat has no messages.');
    });

    test('is marked in the list of chat files and in the recent chats', async ({ page }) => {
        await page.evaluate(async avatar => {
            const { characters, displayPastChats, selectCharacterById } = await import('./script.js');
            await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
            await displayPastChats();
        }, avatar);
        await expect(page.locator('#select_chat_div .select_chat_block_mes')).toHaveText(NOTICE);

        await page.evaluate(async () => (await import('./script.js')).closeCurrentChat());
        await expect(page.locator('.recentChat').filter({ hasText: name }).locator('.chatMessage')).toHaveText(NOTICE);
        expect(await getHint(page), 'the welcome page is no chat').toBe('none');
    });

    test('is marked when it is a group', async ({ page }) => {
        const group = JSON.parse(await create(page, '/api/groups/create', { name, members: [avatar], avatar_url: '', allow_self_responses: false, activation_strategy: 0, generation_mode: 0, disabled_members: [], fav: false, chat_id: name, chats: [name] }));
        await page.evaluate(async id => (await import('./scripts/group-chats.js')).openGroupById(id), group.id);
        await expect.poll(() => getHint(page)).toContain('This chat has no messages.');
        await create(page, '/api/groups/delete', { id: group.id });
    });
});
