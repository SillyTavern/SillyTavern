import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('switching background tabs during conversion keeps the original upload destination', async ({ page }) => {
    await testSetup.awaitST({ page });
    const destinations = [];
    await page.route('**/api/{images,backgrounds}/upload', route => {
        destinations.push(new URL(route.request().url()).pathname);
        // Do not change the user's global background.
        return route.fulfill({ status: 400 });
    });
    await page.evaluate(async () => {
        const host = await import('/script.js');
        const index = host.characters.push({ avatar: 'first.png', name: 'First', chat: 'shared' }) - 1;
        host.setCharacterId(index);
        $('#bg_tabs').tabs('option', 'active', 0);
        window.convertVideoToAnimatedWebp = async () => {
            $('#bg_tabs').tabs('option', 'active', 1);
            return new Uint8Array([1]);
        };
    });

    const input = page.locator('#add_bg_button');
    await input.setInputFiles({ name: 'video.mp4', mimeType: 'video/mp4', buffer: Buffer.from('synthetic') });
    await expect(input).toHaveValue('');
    expect(destinations).toEqual(['/api/backgrounds/upload']);
});

test('a pending chat background upload cannot write to a newly opened chat', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        const host = await import('/script.js');
        const index = host.characters.push({ avatar: 'first.png', name: 'First', chat: 'shared' }) - 1;
        host.setCharacterId(index);
        host.updateChatMetadata({}, true);
        $('#bg_tabs').tabs('option', 'active', 1);
    });

    const uploads = [];
    await page.route('**/api/chats/save', route => route.fulfill({ json: { ok: true } }));
    await page.route('**/api/images/upload', async route => {
        uploads.push(route.request().postDataJSON().ch_name);
        // Change the owner before the first response arrives, reusing the chat filename.
        await page.evaluate(async () => {
            const host = await import('/script.js');
            host.startChatLoad();
            const index = host.characters.push({ avatar: 'second.png', name: 'Second', chat: 'shared' }) - 1;
            host.setCharacterId(index);
            host.updateChatMetadata({}, true);
        });
        await route.fulfill({ json: { path: '/user/images/First/example.png' } });
    });

    const input = page.locator('#add_bg_button');
    const file = { name: 'example.png', mimeType: 'image/png', buffer: Buffer.from('synthetic') };
    await input.setInputFiles([file, { ...file, name: 'next.png' }]);
    await expect(input).toHaveValue('');
    expect(uploads).toEqual(['First']);
    expect(await page.evaluate(() => SillyTavern.getContext().chatMetadata.chat_backgrounds)).toBeUndefined();
});
