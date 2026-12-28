import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Tag lists', () => {
    let memberTag, otherTag, unusedTag, avatars, groupId;

    const post = (page, route, body) => page.evaluate(async ({ route, body }) => {
        const { getRequestHeaders } = await import('./script.js');
        const response = await fetch(route, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        return response.text();
    }, { route, body });

    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
        const prefix = `tagtest-${Date.now()}`;
        [memberTag, otherTag, unusedTag] = ['member', 'other', 'unused'].map(name => `${prefix}-${name}`);
        avatars = [];
        for (const name of ['Member', 'Other']) {
            avatars.push(await post(page, '/api/characters/create', { ch_name: `${prefix}-${name}`, first_mes: 'Hi' }));
        }
        const group = await post(page, '/api/groups/create', { name: prefix, members: [avatars[0]], chat_id: prefix, chats: [prefix] });
        groupId = JSON.parse(group).id;

        await page.evaluate(async ({ avatars, memberTag, otherTag, unusedTag }) => {
            const { getCharacters } = await import('./script.js');
            const { tags, tag_map } = await import('./scripts/tags.js');
            // Folders are always printed, no matter how many other tags there are
            tags.push(...[memberTag, otherTag, unusedTag].map(id => ({ id, name: id, folder_type: 'OPEN' })));
            tag_map[avatars[0]] = [memberTag];
            tag_map[avatars[1]] = [memberTag, otherTag];
            await getCharacters();
        }, { avatars, memberTag, otherTag, unusedTag });
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(async ({ avatars, ids }) => {
            const { closeCurrentChat, saveSettings } = await import('./script.js');
            const { tags, tag_map } = await import('./scripts/tags.js');
            await closeCurrentChat();
            tags.splice(0, tags.length, ...tags.filter(tag => !ids.includes(tag.id)));
            avatars.forEach(avatar => delete tag_map[avatar]);
            await saveSettings();
        }, { avatars, ids: [memberTag, otherTag, unusedTag] });
        await post(page, '/api/groups/delete', { id: groupId });
        for (const avatar of avatars) {
            await post(page, '/api/characters/delete', { avatar_url: avatar, delete_chats: true });
        }
    });

    test('the character list offers only tags that are assigned', async ({ page }) => {
        const filter = page.locator('#rm_characters_block .rm_tag_filter');
        await expect(filter.locator(`[id="${memberTag}"]`)).toHaveCount(1);
        await expect(filter.locator(`[id="${otherTag}"]`)).toHaveCount(1);
        await expect(filter.locator(`[id="${unusedTag}"]`)).toHaveCount(0);
    });

    test('the group member list marks tags that no member has', async ({ page }) => {
        await page.evaluate(async id => (await import('./scripts/group-chats.js')).openGroupById(id), groupId);
        const filter = page.locator('#rm_group_members_header ~ .rm_tag_controls .rm_tag_filter');
        await expect(filter.locator(`[id="${memberTag}"]`)).not.toHaveClass(/tag-absent/);
        await expect(filter.locator(`[id="${otherTag}"]`)).toHaveClass(/tag-absent/);
        await expect(filter.locator(`[id="${unusedTag}"]`)).toHaveCount(0);
    });

    test('Manage Tags counts the characters of each tag', async ({ page }) => {
        await page.evaluate(() => $('#rm_characters_block .rm_tag_filter .manageTags').trigger('click'));
        const count = id => page.locator(`.tag_view_item[id="${id}"] .tag_view_counter_value`);
        await expect(count(memberTag)).toHaveText('2');
        await expect(count(otherTag)).toHaveText('1');
        await expect(count(unusedTag)).toHaveText('0');
    });
});
