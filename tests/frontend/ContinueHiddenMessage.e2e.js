import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

async function setupContinue(page, hidden = false) {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.main_api = 'kobold';
        settings.kai_settings = { ...settings.kai_settings, streaming_kobold: false };
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response, json: data });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    let requests = 0;
    await page.route('**/api/backends/kobold/generate', route => {
        requests++;
        return route.fulfill({ json: { results: [{ text: ' and more.' }] } });
    });
    await testSetup.awaitST({ page });
    // Wait for the welcome messages before replacing the chat.
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });

    await page.evaluate(async hidden => {
        const { addOneMessage, chat, newAssistantChat, setOnlineStatus } = await import('/script.js');
        const { power_user } = await import('/scripts/power-user.js');
        power_user.click_to_edit = true;
        power_user.auto_save_msg_edits = false;
        await newAssistantChat({ temporary: true });
        const question = { name: 'User', is_user: true, is_system: false, mes: 'Middle question', extra: {} };
        const reply = {
            name: 'Assistant', is_user: false, is_system: hidden, mes: 'Last reply',
            gen_started: 1000, gen_finished: 2000,
            swipe_id: 0, swipes: ['Last reply'], extra: {},
        };
        for (const message of [question, reply]) {
            chat.push(message);
            await addOneMessage(message);
        }

        setOnlineStatus('Test');
    }, hidden);
    return () => requests;
}

test('Continue leaves a hidden last message intact and works after unhiding it', async ({ page }) => {
    const requestCount = await setupContinue(page, true);
    const blocked = await page.evaluate(async () => {
        const { chat, Generate, isGenerating, setSendButtonState } = await import('/script.js');
        setSendButtonState(true);
        await Generate('continue');
        const last = chat.at(-1);
        return { text: last.mes, swipe: last.swipes[last.swipe_id], started: last.gen_started, generating: isGenerating() };
    });

    expect(blocked).toEqual({ text: 'Last reply', swipe: 'Last reply', started: 1000, generating: false });
    expect(requestCount()).toBe(0);

    const continued = await page.evaluate(async () => {
        const { chat, Generate } = await import('/script.js');
        chat.at(-1).is_system = false;
        await Generate('continue');
        return chat.at(-1).mes;
    });
    expect(requestCount()).toBe(1);
    expect(continued).toBe('Last reply and more.');
});

for (const state of ['generating', 'swiping']) {
    test(`Click to Edit skips only the last message while ${state}`, async ({ page }) => {
        await setupContinue(page);
        await page.locator('body').evaluate((body, state) => body.dataset[state] = 'true', state);
        const last = page.locator('#chat .last_mes');
        await last.locator('.mes_text').click();
        await expect(last.locator('.edit_textarea')).toHaveCount(0);

        const earlier = page.locator('#chat .mes:not(.last_mes)').last();
        await earlier.locator('.mes_text').click();
        await expect(earlier.locator('.edit_textarea')).toHaveValue('Middle question');
    });
}

test('/continue refuses an open edit and uses the confirmed text on retry', async ({ page }) => {
    const requestCount = await setupContinue(page);
    const last = page.locator('#chat .last_mes');
    await last.locator('.mes_text').click();
    await last.locator('.edit_textarea').fill('Edited reply');
    const runContinue = () => page.evaluate(async () => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        await executeSlashCommandsWithOptions('/continue await=true');
    });
    await runContinue();
    expect(requestCount()).toBe(0);
    await expect(last.locator('.edit_textarea')).toHaveValue('Edited reply');

    await last.locator('.mes_edit_done').click();
    await expect(last.locator('.edit_textarea')).toHaveCount(0);
    await runContinue();
    expect(requestCount()).toBe(1);
    await expect(last.locator('.mes_text')).toHaveText('Edited reply and more.');
});
