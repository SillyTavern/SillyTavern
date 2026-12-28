import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(async ({ page }) => {
    // A fresh account would be asked for its name before the app is ready.
    await page.route('**/api/settings/get', async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify({ ...JSON.parse(data.settings), firstRun: false }) } });
    });
    await testSetup.awaitST({ page });
});

for (const [name, padding] of [['at the top of the chat', 0], ['below what covers the top of the chat', 60]]) {
    test(`Visual Novel Mode shows the beginning of the last message ${name}`, async ({ page }) => {
        const distance = await page.evaluate(async (padding) => {
            const { chat, addOneMessage, scrollChatToBottom } = await import('./script.js');
            const { power_user } = await import('./scripts/power-user.js');
            power_user.waifuMode = true;
            power_user.auto_scroll_chat_to_bottom = true;
            const element = document.getElementById('chat');
            element.style.scrollPaddingTop = `${padding}px`;
            for (const isUser of [true, false]) {
                const message = { name: 'Test', is_user: isUser, send_date: new Date().toISOString(), mes: 'A long message.\n\n'.repeat(100), extra: {} };
                chat.push(message);
                addOneMessage(message, { scroll: false });
            }
            scrollChatToBottom();
            return element.querySelector('.last_mes').getBoundingClientRect().top - element.getBoundingClientRect().top;
        }, padding);
        expect(Math.abs(distance - padding)).toBeLessThanOrEqual(2);
    });
}
