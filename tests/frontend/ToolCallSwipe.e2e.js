import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Swiping an assistant reply with a tool call', () => {
    test.beforeEach(testSetup.goST);

    test('non-streamed completion', async ({ page }) => {
        await checkToolCallSwipe(page, false);
    });
    test('streamed completion', async ({ page }) => {
        await checkToolCallSwipe(page, true);
    });
});

async function checkToolCallSwipe(page, stream) {
    const requests = [];
    const call = { index: 0, id: 'call_weather', type: 'function', function: { name: 'get_weather', arguments: '{}' } };
    const originalCall = { ...call, id: 'call_original' };
    const replies = [
        { content: '', tool_calls: [originalCall] },
        { content: 'Original greeting' },
        { content: '', tool_calls: [call] },
        { content: 'It is sunny.' },
        { content: 'Bring sunglasses.' },
    ];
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

    await page.waitForFunction(() => document.querySelector('dialog[open] .popup-button-ok')
        || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.getByRole('dialog').filter({ hasText: 'Welcome to SillyTavern!' });
    if (await welcome.count()) {
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    await page.evaluate(async stream => {
        const { changeMainAPI, newAssistantChat, setOnlineStatus } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        const { ToolManager } = await import('./scripts/tool-calling.js');
        await newAssistantChat({ temporary: true });
        changeMainAPI('openai');
        Object.assign(oai_settings, {
            chat_completion_source: 'custom',
            custom_model: 'tool-test-model',
            stream_openai: stream,
            function_calling: true,
        });
        setOnlineStatus('Valid');
        ToolManager.registerFunctionTool({
            name: 'get_weather',
            description: 'Get the weather.',
            parameters: { type: 'object', properties: {} },
            action: () => 'Sunny',
        });
    }, stream);

    await page.locator('#send_textarea').fill('What is the weather?');
    await page.locator('#send_but').click();
    const original = page.locator('.mes').filter({ hasText: 'Original greeting' });
    await original.locator('.swipe_right').click();
    await expect(page.locator('.mes_text').last()).toHaveText('It is sunny.');
    expect(requests).toHaveLength(4);
    expect(requests[2].messages).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ tool_call_id: originalCall.id }),
    ]));
    expect(requests[3].messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'tool', tool_call_id: call.id, content: expect.stringContaining('Sunny') }),
    ]));

    const result = await page.evaluate(() => SillyTavern.getContext().chat
        .filter(message => !message.is_user && !message.is_system)
        .map(({ mes, swipes, swipe_id }) => ({ mes, swipes, swipe_id })));
    expect(result).toEqual([{ mes: 'It is sunny.', swipes: ['Original greeting', 'It is sunny.'], swipe_id: 1 }]);

    const swiped = page.locator('.last_mes');
    await expect(swiped.locator('.swipes-counter')).toHaveText('2/2');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveText('Tool calls: get_weather');
    await swiped.locator('.swipe_left').click();
    await expect(swiped.locator('.mes_text')).toHaveText('Original greeting');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveCount(0);
    await swiped.locator('.swipe_right').click();
    await expect(swiped.locator('.mes_text')).toHaveText('It is sunny.');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveText('Tool calls: get_weather');

    await page.locator('#send_textarea').fill('What should I bring?');
    await page.locator('#send_but').click();
    await expect(page.locator('.mes_text').last()).toHaveText('Bring sunglasses.');
    expect(requests[4].messages.filter(message => message.role === 'tool').map(message => message.tool_call_id))
        .toEqual([call.id]);
}
