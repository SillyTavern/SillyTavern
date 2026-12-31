import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        const { addChatBackupsBrowser } = await import('./scripts/chat-backups.js');
        addChatBackupsBrowser();
        $('#shadow_select_chat_popup').show();
    });
});

test('shows the pending backup list until the backups arrive', async ({ page }) => {
    const request = Promise.withResolvers();
    await page.route('**/api/backups/chat/get', route => request.resolve(route));
    await page.getByRole('button', { name: 'Backups' }).click();
    const route = await request.promise;
    const list = page.locator('.chatBackupsList');
    await expect(list).toBeVisible();
    await expect(list).toHaveText('Loading…');

    await route.fulfill({ json: [{ file_name: 'chat_example.jsonl', last_mes: 1600000000000, file_size: '1 KB', chat_items: 4 }] });
    await expect(list).toContainText('chat_example.jsonl');
    await expect(list).not.toContainText('Loading…');
});

test('distinguishes a failed request from an empty backup list on retry', async ({ page }) => {
    await page.route('**/api/backups/chat/get', route => route.fulfill({ json: [] }));
    await page.route('**/api/backups/chat/get', route => route.fulfill({ status: 500 }), { times: 1 });
    const button = page.getByRole('button', { name: 'Backups' });
    const list = page.locator('.chatBackupsList');
    await button.click();
    await expect(list).toHaveText('Could not load backups.');
    await button.click();
    await button.click();
    await expect(list).toHaveText('No backups found.');
});
