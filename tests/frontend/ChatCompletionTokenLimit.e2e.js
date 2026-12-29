import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * Sends a background request without a preset, like a connection profile that has none.
 * @param {import('@playwright/test').Page} page
 * @param {object} request Request fields
 * @param {string} [setting] Selected token limit parameter
 * @returns {Promise<object>} What the server gets
 */
async function getSentBody(page, request, setting = 'auto') {
    const sent = page.waitForRequest('**/api/backends/chat-completions/generate');
    await page.route('**/api/backends/chat-completions/generate', route => route.fulfill({ json: { choices: [{ message: { content: 'Done' } }] } }));
    await page.evaluate(async ({ request, setting }) => {
        const { oai_settings } = await import('./scripts/openai.js');
        oai_settings.openai_token_limit_parameter = setting;
        await SillyTavern.getContext().ChatCompletionService.processRequest({
            chat_completion_source: 'openai',
            messages: [{ role: 'user', content: 'Hello' }],
            ...request,
        }, {});
    }, { request, setting });
    return (await sent).postDataJSON();
}

test.describe('Token limit of background Chat Completion requests', () => {
    test.beforeEach(testSetup.awaitST);

    test('newer OpenAI models get max_completion_tokens', async ({ page }) => {
        const body = await getSentBody(page, { model: 'gpt-5.6', max_tokens: 300 });
        expect(body.max_completion_tokens).toBe(300);
        expect(body).not.toHaveProperty('max_tokens');
    });

    test('older OpenAI models keep max_tokens', async ({ page }) => {
        const body = await getSentBody(page, { model: 'gpt-4o-mini', max_tokens: 300 });
        expect(body.max_tokens).toBe(300);
        expect(body).not.toHaveProperty('max_completion_tokens');
    });

    test('the selected parameter is used', async ({ page }) => {
        const body = await getSentBody(page, { model: 'gpt-4o-mini', max_tokens: 300 }, 'max_completion_tokens');
        expect(body.max_completion_tokens).toBe(300);
        expect(body).not.toHaveProperty('max_tokens');
    });

    test('other sources are left alone', async ({ page }) => {
        const body = await getSentBody(page, { chat_completion_source: 'openrouter', model: 'openai/gpt-5.6', max_tokens: 300 });
        expect(body.max_tokens).toBe(300);
        expect(body).not.toHaveProperty('max_completion_tokens');
    });

    test('a request without a limit gets none', async ({ page }) => {
        const body = await getSentBody(page, { model: 'gpt-5.6' });
        expect(body).not.toHaveProperty('max_tokens');
        expect(body).not.toHaveProperty('max_completion_tokens');
    });
});
