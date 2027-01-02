import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function waitForAppReady(page) {
    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding')
        || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('Image test user');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
}

test.describe('Image generation as a function tool', () => {
    test.beforeEach(testSetup.goST);

    test('tells the model when no image was generated', async ({ page }) => {
        await page.route('**/api/sd/sdcpp/generate', route => route.fulfill({ status: 500, body: 'Out of memory' }));
        await waitForAppReady(page);

        const result = await page.evaluate(async () => {
            const { extensionSettings, ToolManager } = window.SillyTavern.getContext();
            Object.assign(extensionSettings.sd, { source: 'sdcpp', sdcpp_url: 'http://localhost:1234' });
            $('#sd_function_tool').prop('checked', true).trigger('input');
            const result = await ToolManager.invokeFunctionTool('GenerateImage', { prompt: 'A harbour at night' });
            return { isError: result instanceof Error, text: String(result) };
        });
        expect(result).toEqual({ isError: true, text: expect.stringContaining('No image was generated') });
    });

    for (const stream of [false, true]) {
        test(`places tool call and result before the generated image in chat and prompt context (streaming: ${stream})`, async ({ page }) => {
            const requests = [];
            const imageToolCall = {
                index: 0,
                id: 'call_generate_image',
                type: 'function',
                function: { name: 'GenerateImage', arguments: JSON.stringify({ prompt: 'A harbour at night' }) },
            };
            const replies = [
                { content: '', tool_calls: [imageToolCall] },
                { content: 'Here is the harbour at night.' },
            ];

            await page.route('**/api/sd/sdcpp/generate', route => route.fulfill({
                json: { images: [TINY_PNG_BASE64] },
            }));
            await page.route('**/api/backends/chat-completions/generate', async route => {
                const body = route.request().postDataJSON();
                const reply = replies[requests.push(body) - 1];
                if (body.stream) {
                    const event = { choices: [{ index: 0, delta: reply }] };
                    await route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n` });
                } else {
                    await route.fulfill({ json: { choices: [{ index: 0, message: reply }] } });
                }
            });

            await waitForAppReady(page);
            await page.evaluate(async (useStream) => {
                const { changeMainAPI, newAssistantChat, setOnlineStatus } = await import('./script.js');
                const { oai_settings } = await import('./scripts/openai.js');
                const { extensionSettings } = window.SillyTavern.getContext();
                await newAssistantChat({ temporary: true });
                changeMainAPI('openai');
                Object.assign(oai_settings, {
                    chat_completion_source: 'custom',
                    custom_model: 'tool-image-test-model',
                    stream_openai: useStream,
                    function_calling: true,
                    image_inlining: true,
                });
                Object.assign(extensionSettings.sd, {
                    source: 'sdcpp',
                    sdcpp_url: 'http://localhost:1234',
                    tool_visible: true,
                });
                setOnlineStatus('Valid');
                $('#sd_function_tool').prop('checked', true).trigger('input');
            }, stream);

            await page.locator('#send_textarea').fill('Generate an image of a harbour at night');
            await page.locator('#send_but').click();
            await expect(page.locator('.last_mes .mes_text')).toHaveText('Here is the harbour at night.');

            expect(requests).toHaveLength(2);
            const followUpMessages = requests[1].messages;
            const userIdx = followUpMessages.findIndex(m => m.role === 'user' && String(m.content).includes('Generate an image'));
            const toolCallIdx = followUpMessages.findIndex(m => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.some(tc => tc.id === 'call_generate_image'));
            const toolResultIdx = followUpMessages.findIndex(m => m.role === 'tool' && m.tool_call_id === 'call_generate_image');
            const inlineImageIdx = followUpMessages.findIndex(m => Array.isArray(m.content) && m.content.some(part => part.type === 'image_url'));

            expect(userIdx).toBeGreaterThanOrEqual(0);
            expect(toolCallIdx).toBeGreaterThan(userIdx);
            expect(toolResultIdx).toBe(toolCallIdx + 1);
            expect(inlineImageIdx).toBeGreaterThan(toolResultIdx);

            const domState = await page.evaluate(() => {
                const { chat } = window.SillyTavern.getContext();
                const toolChatIdx = chat.findIndex(m => Array.isArray(m.extra?.tool_invocations));
                const imageChatIdx = chat.findIndex(m => Array.isArray(m.extra?.media) && m.extra.media.length > 0);
                const mesIds = Array.from(document.querySelectorAll('#chat .mes')).map(el => Number(el.getAttribute('mesid')));
                return { toolChatIdx, imageChatIdx, mesIds, chatLen: chat.length };
            });
            expect(domState.toolChatIdx).toBeGreaterThan(0);
            expect(domState.imageChatIdx).toBeGreaterThan(domState.toolChatIdx);
            expect(domState.mesIds).toEqual(Array.from({ length: domState.chatLen }, (_, i) => i));
        });
    }
});
