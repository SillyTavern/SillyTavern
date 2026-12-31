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

for (const [description, mes, expected] of [
    ['the text around a tag that is never closed', '<pic prompt="1girl, a > b"> She smiles. <i>Hidden</i> Bye.', 'She smiles. Bye.'],
    ['nothing from a block with another block in it', '<div><b>Hidden</b> hidden</div> Answer', 'Answer'],
    ['nothing from a block nested in one with the same name', '<div><div><b>Hidden</b></div>Hidden</div> Answer', 'Answer'],
    ['nothing from a block with a tag in a quoted attribute', '<div title=\'<i>\'>Hidden</div> Answer <i>Hidden</i>', 'Answer'],
    ['nothing from a block that mentions its own tag', '<think>I should use <think> here</think> Answer', 'Answer'],
    ['nothing from a block closed with a different name', '<thinking>Hidden</think> Answer', 'Answer'],
    ['nothing from a block with a self-closing tag of the same name', '<div><div><b>Hidden</b></div>Hidden<div/></div> Answer', 'Answer'],
    ['words on both sides of a line break tag', 'Hello<br>world', 'Hello world'],
    ['text that only looks like a tag', 'I <3 you -> really', 'I <3 you -> really'],
]) {
    test('TTS with skipped tags narrates ' + description, async ({ page }) => {
        const narration = page.waitForEvent('console', message => message.text().startsWith('TTS: '));
        await page.evaluate(mes => {
            const { chat, extensionSettings } = SillyTavern.getContext();
            Object.assign(extensionSettings.tts, {
                enabled: true,
                narrate_by_paragraphs: false,
                skip_tags: true,
                apply_regex: false,
            });
            const id = chat.push({ name: 'Test', mes }) - 1;
            const message = document.createElement('div');
            message.className = 'mes';
            message.setAttribute('mesid', String(id));
            const button = document.createElement('button');
            button.className = 'mes_narrate';
            message.append(button);
            document.body.append(message);
            button.click();
        }, mes);
        expect((await narration).text()).toBe('TTS: ' + expected);
    });
}
