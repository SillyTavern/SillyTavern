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
