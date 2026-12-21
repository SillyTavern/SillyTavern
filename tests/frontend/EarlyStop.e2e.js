import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(async ({ page }) => {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.main_api = 'openai';
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response, json: data });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: {} }));
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });
});

test('a truncated Google stream warns once after the last chunk', async ({ page }) => {
    await page.route('**/api/backends/chat-completions/generate', route => {
        const chunks = [
            { candidates: [{ content: { parts: [{ text: 'Sunlight contains many colors. As light travels through the atmosphere, blue light scatters more because' }] } }] },
            { candidates: [{ finishReason: 'MAX_TOKENS' }] },
            { usageMetadata: { totalTokenCount: 62 } },
        ];
        return route.fulfill({ contentType: 'text/event-stream', body: chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') });
    });
    await page.evaluate(async () => {
        const { newAssistantChat, setOnlineStatus } = await import('/script.js');
        const { oai_settings } = await import('/scripts/openai.js');
        await newAssistantChat({ temporary: true });
        Object.assign(oai_settings, { chat_completion_source: 'makersuite', stream_openai: true, openai_max_tokens: 40 });
        setOnlineStatus('Test');
    });
    await page.locator('#send_textarea').fill('Why is the sky blue? Explain in detail.');
    await page.locator('#send_but').click();
    await expect(page.locator('#chat')).toContainText('blue light scatters', { timeout: 15000 });
    await expect(page.locator('.toast-warning')).toContainText('40 tokens');
    await expect(page.locator('.toast-warning')).toHaveCount(1);
});

test('normal, tool and quiet completions stay silent while filtered replies warn', async ({ page }) => {
    async function request(reason, type) {
        await page.route('**/api/backends/chat-completions/generate', route => route.fulfill({
            json: { choices: [{ message: { content: 'Test' }, finish_reason: reason }] },
        }), { times: 1 });
        await page.evaluate(async type => {
            const { oai_settings, sendOpenAIRequest } = await import('/scripts/openai.js');
            oai_settings.stream_openai = false;
            await sendOpenAIRequest(type, [{ role: 'user', content: 'Test' }], null);
        }, type);
    }

    const warning = page.locator('.toast-warning');
    await request('stop', 'normal');
    await expect(warning).toHaveCount(0);
    await request('tool_calls', 'normal');
    await expect(warning).toHaveCount(0);
    await request('length', 'quiet');
    await expect(warning).toHaveCount(0);
    await request('content_filter', 'continue');
    await expect(warning).toContainText('CONTENT_FILTER');
});

test('a blocked prompt without candidates warns at the stream terminator', async ({ page }) => {
    await page.route('**/api/backends/chat-completions/generate', route => route.fulfill({
        contentType: 'text/event-stream',
        body: 'data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\ndata: [DONE]\n\n',
    }));
    await page.evaluate(async () => {
        const { oai_settings, sendOpenAIRequest } = await import('/scripts/openai.js');
        Object.assign(oai_settings, { chat_completion_source: 'makersuite', stream_openai: true });
        const stream = await sendOpenAIRequest('normal', [{ role: 'user', content: 'Test' }], null);
        for await (const chunk of stream()) {
            if (chunk.text) throw new Error('Unexpected reply');
        }
    });
    await expect(page.locator('.toast-warning')).toContainText('blocked the prompt (SAFETY)');
});
