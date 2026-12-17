import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('Continue leaves a hidden last message intact and works after unhiding it', async ({ page }) => {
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

    const blocked = await page.evaluate(async () => {
        const { addOneMessage, chat, Generate, isGenerating, newAssistantChat, setOnlineStatus, setSendButtonState } = await import('/script.js');
        await newAssistantChat({ temporary: true });
        const question = { name: 'User', is_user: true, is_system: false, mes: 'Middle question', extra: {} };
        const reply = {
            name: 'Assistant', is_user: false, is_system: true, mes: 'Last reply',
            gen_started: 1000, gen_finished: 2000,
            swipe_id: 0, swipes: ['Last reply'], extra: {},
        };
        for (const message of [question, reply]) {
            chat.push(message);
            await addOneMessage(message);
        }

        setOnlineStatus('Test');
        setSendButtonState(true);
        await Generate('continue');
        const last = chat.at(-1);
        return { text: last.mes, swipe: last.swipes[last.swipe_id], started: last.gen_started, generating: isGenerating() };
    });

    expect(blocked).toEqual({ text: 'Last reply', swipe: 'Last reply', started: 1000, generating: false });
    expect(requests).toBe(0);

    const continued = await page.evaluate(async () => {
        const { chat, Generate } = await import('/script.js');
        chat.at(-1).is_system = false;
        await Generate('continue');
        return chat.at(-1).mes;
    });
    expect(requests).toBe(1);
    expect(continued).toBe('Last reply and more.');
});
