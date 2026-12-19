import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Welcome screen', () => {
    test.beforeEach(testSetup.awaitST);

    for (const address of ['**/api/chats/recent', '**/templates/welcomePanel.html*']) {
        test(`stays out of a temporary chat that is opened while it loads (${address})`, async ({ page }) => {
            let release;
            const released = new Promise(resolve => { release = resolve; });
            let isHeld = false;
            await page.route(address, async route => {
                isHeld = true;
                await released;
                await route.continue();
            });
            await page.reload();
            await expect.poll(async () => {
                // A new account is asked for a name first
                const onboarding = page.locator('dialog[open] .popup-button-ok');
                if (await onboarding.isVisible()) await onboarding.click();
                return isHeld;
            }).toBe(true);

            const getMessages = () => page.evaluate(() => SillyTavern.getContext().chat.map(message => message.extra?.type));
            await page.evaluate(async () => (await import('./script.js')).newAssistantChat({ temporary: true }));
            expect(await getMessages()).toEqual(['assistant_note']);

            const finished = page.waitForEvent('console', message => message.text().includes('Chat changed while loading the welcome screen'));
            release();
            await finished;
            expect(await getMessages()).toEqual(['assistant_note']);
            await expect(page.locator('#chat .welcomePanel')).toHaveCount(0);
        });
    }
});
