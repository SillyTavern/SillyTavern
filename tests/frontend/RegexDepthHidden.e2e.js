import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('applies the regex depth limit to hidden messages too', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { chat, messageFormatting } = await import('./script.js');
        const { extension_settings } = await import('./scripts/extensions.js');

        const script = { id: 'depth-test', scriptName: 'depth-test', findRegex: '/word/g', replaceString: 'changed', trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: null, maxDepth: 1 };
        const originalChat = chat.splice(0);
        const originalScripts = extension_settings.regex;
        extension_settings.regex = [script];
        try {
            // Hidden messages at index 1 and 4
            chat.push(...[false, true, false, false, true, false].map(is_system => ({ name: 'Test', mes: 'word', is_user: false, is_system })));
            return chat.map((message, id) => messageFormatting(message.mes, message.name, message.is_system, message.is_user, id).includes('changed'));
        } finally {
            chat.splice(0, chat.length, ...originalChat);
            extension_settings.regex = originalScripts;
        }
    });

    // Visible messages after each one: 3, 3, 2, 1, 1, 0
    expect(result).toEqual([false, false, false, true, true, true]);
});
