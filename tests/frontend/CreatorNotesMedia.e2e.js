import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('Creator’s Notes can block remote media independently of chat rendering', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        const { formatCreatorNotes, decodeStyleTags, encodeStyleTags } = await import('/scripts/chats.js');
        const { DOMPurify } = await import('/lib.js');
        const old = {
            forbid_external_media: power_user.forbid_external_media,
            forbid_external_media_in_creator_notes: power_user.forbid_external_media_in_creator_notes,
            external_media_allowed_overrides: power_user.external_media_allowed_overrides,
            external_media_forbidden_overrides: power_user.external_media_forbidden_overrides,
        };
        const url = 'https://example.invalid/remote.png';
        const markdown = `<img src="${url}">\n\n<img src="/img/ai4.png">\n\n<a href="https://example.invalid/">Link</a>\n\n<style>.note { background-image: url(${url}); color: red; }</style>`;
        const renderChat = () => decodeStyleTags(DOMPurify.sanitize(encodeStyleTags(markdown), {
            MESSAGE_SANITIZE: true,
            ADD_TAGS: ['custom-style'],
        }));
        try {
            power_user.forbid_external_media = false;
            power_user.forbid_external_media_in_creator_notes = true;
            power_user.external_media_allowed_overrides = [];
            power_user.external_media_forbidden_overrides = [];
            const notes = formatCreatorNotes(markdown, '');
            const chat = renderChat();
            power_user.forbid_external_media_in_creator_notes = false;
            const unrestrictedNotes = formatCreatorNotes(markdown, '');
            power_user.forbid_external_media = true;
            const globallyRestrictedNotes = formatCreatorNotes(markdown, '');
            return {
                remoteBlocked: !notes.includes(url),
                localRetained: notes.includes('/img/ai4.png'),
                linkRetained: notes.includes('href="https://example.invalid/"'),
                styleRetained: notes.includes('color: red'),
                chatAllowed: chat.includes(url),
                notesAllowedWhenOff: unrestrictedNotes.includes(url),
                globalBlockRespected: !globallyRestrictedNotes.includes(url),
            };
        } finally {
            Object.assign(power_user, old);
        }
    });
    expect(result).toEqual({
        remoteBlocked: true,
        localRetained: true,
        linkRetained: true,
        styleRetained: true,
        chatAllowed: true,
        notesAllowedWhenOff: true,
        globalBlockRespected: true,
    });
});

test('Creator’s Notes setting is bound to the user preference', async ({ page }) => {
    const setting = page.locator('#forbid_external_media_in_creator_notes');
    await expect(setting).toHaveCount(1);
    const original = await setting.isChecked();
    try {
        await setting.evaluate((el, checked) => {
            el.checked = checked;
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }, !original);
        const actual = await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            return power_user.forbid_external_media_in_creator_notes;
        });
        expect(actual).toBe(!original);
    } finally {
        await setting.evaluate((el, checked) => {
            el.checked = checked;
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }, original);
    }
});
