import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

for (const filter of ['skip_tags', 'apply_regex']) {
    test('TTS filters multiline blocks before narrating paragraphs with ' + filter, async ({ page }) => {
        const firstParagraph = page.waitForEvent('console', message => message.text().startsWith('TTS: '));
        await page.evaluate(filter => {
            const { chat, extensionSettings } = SillyTavern.getContext();
            Object.assign(extensionSettings.tts, {
                enabled: true,
                narrate_by_paragraphs: true,
                skip_tags: filter === 'skip_tags',
                apply_regex: filter === 'apply_regex',
                regex_pattern: '/<thinking>.*?<\\/thinking>/gs',
            });
            const id = chat.push({ name: 'Test', mes: '<thinking>\nHidden\n</thinking>\nAnswer\nNext' }) - 1;
            const message = document.createElement('div');
            message.className = 'mes';
            message.setAttribute('mesid', String(id));
            const button = document.createElement('button');
            button.className = 'mes_narrate';
            message.append(button);
            document.body.append(message);
            button.click();
        }, filter);
        expect((await firstParagraph).text()).toBe('TTS: Answer');
    });
}

test('Preview narration text shows filtered paragraphs without starting playback', async ({ page }) => {
    await page.evaluate(() => {
        const { chat, extensionSettings, addOneMessage } = SillyTavern.getContext();
        Object.assign(extensionSettings.tts, { enabled: true, narrate_by_paragraphs: true, skip_tags: true });
        document.body.classList.add('tts', 'expandMessageActions');
        const message = { name: 'Test', mes: '<thinking>\nHidden\n</thinking>\nAnswer\nNext', is_user: false, is_system: false, extra: {} };
        chat.push(message);
        addOneMessage(message);
    });
    const state = () => page.evaluate(() => ({
        message: SillyTavern.getContext().chat.at(-1),
        audio: document.querySelector('#tts_audio').getAttribute('src'),
    }));
    const before = await state();
    const preview = page.locator('#chat .mes').last().getByTitle('Preview narration text');
    await expect(preview).toBeVisible();
    await preview.click();
    const dialog = page.locator('dialog[open]');
    await expect(dialog.locator('li')).toHaveText(['Answer', 'Next']);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await state()).toEqual(before);
    await page.evaluate(() => {
        Object.assign(SillyTavern.getContext().extensionSettings.tts, { apply_regex: true, regex_pattern: '/.+/gs' });
    });
    await preview.click();
    await expect(dialog).toContainText('No text to narrate.');
});
