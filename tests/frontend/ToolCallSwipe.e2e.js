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

    for (const stream of [false, true]) {
        test(`keeps earlier tool results for a text-only swipe (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { content: '', tool_calls: [originalCall] },
                { content: 'Original greeting' },
                { content: 'A different greeting' },
                { content: 'Bring sunglasses.' },
            ]);

            await page.locator('#send_textarea').fill('What is the weather?');
            await page.locator('#send_but').click();
            await page.locator('.mes').filter({ hasText: 'Original greeting' }).locator('.swipe_right').click();
            await expect(page.locator('.last_mes .mes_text')).toHaveText('A different greeting');
            await expect(page.locator('.last_mes .swipes-counter')).toHaveText('2/2');
            expect.soft(getToolResultIds(requests[2]), 'prompt for the new swipe').toEqual([originalCall.id]);

            await page.locator('#send_textarea').fill('What should I bring?');
            await page.locator('#send_but').click();
            await expect(page.locator('.mes_text').last()).toHaveText('Bring sunglasses.');
            expect(getToolResultIds(requests[3]), 'later prompt with the text-only swipe in history').toEqual([originalCall.id]);
        });
    }
});

test.describe('Repeated provider tool call ids', () => {
    test.beforeEach(testSetup.goST);

    for (const stream of [false, true]) {
        test(`remaps repeats to unique ids and keeps call/result pairing (streaming: ${stream})`, async ({ page }) => {
            const duplicate = { ...call, id: 'call_0' };
            const requests = await setupToolCallChat(page, stream, [
                { content: '', tool_calls: [duplicate] },
                { content: 'Original greeting' },
                { content: '', tool_calls: [duplicate] },
                { content: 'It is sunny.' },
                { content: 'Bring sunglasses.' },
            ]);

            await page.locator('#send_textarea').fill('What is the weather?');
            await page.locator('#send_but').click();
            const original = page.locator('.mes').filter({ hasText: 'Original greeting' });
            await original.locator('.swipe_right').click();
            await expect(page.locator('.mes_text').last()).toHaveText('It is sunny.');
            expect(requests, 'tool call, first reply, swiped tool call, second reply').toHaveLength(4);

            expect.soft(getToolResultIds(requests[1]), 'the first round keeps the provider id').toEqual(['call_0']);

            const promptCalls = requests[3].messages.flatMap(message => (message.tool_calls ?? []).map(toolCall => toolCall.id));
            const promptResults = getToolResultIds(requests[3]);
            expect(new Set(promptCalls).size, 'replayed tool call ids are unique').toBe(promptCalls.length);
            expect(new Set(promptResults).size, 'replayed tool result ids are unique').toBe(promptResults.length);
            for (const id of promptResults) {
                expect(promptCalls, `result ${id} pairs with its call`).toContain(id);
            }
            expect(promptResults, 'the first round kept the provider id').toContain('call_0');
            expect(promptResults.filter(id => id !== 'call_0'), 'the repeated provider id was remapped').toHaveLength(1);

            const stored = await page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipe_info
                .map(info => info.extra?.swipe_tool_calls ?? [])
                .flat()
                .flatMap(round => round.tool_invocations.map(invocation => invocation.id)));
            expect(stored, 'the swiped round stored exactly one invocation').toHaveLength(1);
            expect(stored[0], 'the stored swiped id is not the reused provider id').not.toBe('call_0');

            await page.locator('#send_textarea').fill('What should I bring?');
            await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
            await page.locator('#send_but').click();
            await expect(page.locator('.mes_text').last()).toHaveText('Bring sunglasses.');
            const finalCalls = requests[4].messages.flatMap(message => (message.tool_calls ?? []).map(toolCall => toolCall.id));
            const finalResults = getToolResultIds(requests[4]);
            expect(new Set(finalCalls).size, 'the later prompt keeps tool call ids unique').toBe(finalCalls.length);
            expect(new Set(finalResults).size, 'the later prompt keeps tool result ids unique').toBe(finalResults.length);
            for (const id of finalResults) {
                expect(finalCalls, `result ${id} pairs with its call`).toContain(id);
            }
        });
    }
});

test.describe('Stopping a reply while a tool runs', () => {
    test.beforeEach(testSetup.goST);

    for (const stream of [false, true]) {
        test(`does not wait for the tool, run the next one or go on (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { content: 'One moment.', tool_calls: [{ ...call, id: 'call_slow', function: { name: 'slow', arguments: '{}' } }, { ...call, id: 'call_next', index: 1, function: { name: 'next', arguments: '{}' } }] },
                { content: 'Asked by the tool.' },
                { content: 'Understood.' },
            ]);
            await page.evaluate(() => {
                const { generateQuietPrompt, registerFunctionTool } = SillyTavern.getContext();
                const tool = { description: 'Test tool.', parameters: { type: 'object', properties: {} } };
                registerFunctionTool({
                    ...tool, name: 'slow', action: async () => {
                        window.toolAnswer = await generateQuietPrompt({ quietPrompt: 'Anything else?' });
                        await new Promise(() => { });
                    },
                });
                registerFunctionTool({ ...tool, name: 'next', action: () => { window.nextToolRan = true; } });
            });

            await page.locator('#send_textarea').fill('Go');
            await page.locator('#send_but').click();
            await page.waitForFunction(() => window.toolAnswer === 'Asked by the tool.');
            expect(await page.evaluate(() => SillyTavern.getContext().swipe.isAllowed()), 'the reply is not done yet').toBe(false);
            await page.locator('#mes_stop').click();

            await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
            expect(requests, 'the reply does not go on').toHaveLength(2);
            expect(await page.evaluate(() => window.nextToolRan)).toBeUndefined();

            await page.locator('#send_textarea').fill('Never mind');
            await page.locator('#send_but').click();
            await expect(page.locator('.last_mes .mes_text')).toHaveText('Understood.');
            expect(getToolResultIds(requests[2]), 'the model knows what happened to both calls').toEqual(['call_slow', 'call_next']);
        });
    }
});

const call = { index: 0, id: 'call_weather', type: 'function', function: { name: 'get_weather', arguments: '{}' } };
const originalCall = { ...call, id: 'call_original' };

function getToolResultIds(request) {
    return request.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id);
}

async function setupToolCallChat(page, stream, replies) {
    const requests = [];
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

    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding')
        || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('Tool test user');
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

    return requests;
}

async function checkToolCallSwipe(page, stream) {
    const requests = await setupToolCallChat(page, stream, [
        { content: '', tool_calls: [originalCall] },
        { content: 'Original greeting' },
        { content: '', tool_calls: [call] },
        { content: 'It is sunny.' },
        { content: 'Bring sunglasses.' },
    ]);

    await page.locator('#send_textarea').fill('What is the weather?');
    await page.locator('#send_but').click();
    const original = page.locator('.mes').filter({ hasText: 'Original greeting' });
    await original.locator('.swipe_right').click();
    await expect(page.locator('.mes_text').last()).toHaveText('It is sunny.');
    expect(requests).toHaveLength(4);
    expect(getToolResultIds(requests[2])).toEqual([originalCall.id]);
    expect(requests[3].messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'tool', tool_call_id: call.id, content: expect.stringContaining('Sunny') }),
    ]));
    expect.soft(getToolResultIds(requests[3]), 'swipe continuation prompt').toEqual([originalCall.id, call.id]);

    const result = await page.evaluate(() => SillyTavern.getContext().chat
        .filter(message => !message.is_user && !message.is_system)
        .map(({ mes, swipes, swipe_id }) => ({ mes, swipes, swipe_id })));
    expect(result).toEqual([{ mes: 'It is sunny.', swipes: ['Original greeting', 'It is sunny.'], swipe_id: 1 }]);

    const stored = await page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipe_info.map(info => info.extra?.swipe_tool_calls));
    expect(stored[0], 'the original swipe has no tool calls of its own').toBeUndefined();
    expect(stored[1]).toHaveLength(1);
    expect(Object.keys(stored[1][0]).sort()).toEqual(['api', 'model', 'text', 'tool_invocations']);
    expect(stored[1][0].text).toBe('');
    expect(stored[1][0].tool_invocations[0].id).toBe(call.id);

    const swiped = page.locator('.last_mes');
    await expect(swiped.locator('.swipes-counter')).toHaveText('2/2');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveText('Tool calls: get_weather');
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
    await swiped.locator('.swipe_left').click();
    await expect(swiped.locator('.mes_text')).toHaveText('Original greeting');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveCount(0);
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
    await swiped.locator('.swipe_right').click();
    await expect(swiped.locator('.mes_text')).toHaveText('It is sunny.');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveText('Tool calls: get_weather');

    await page.locator('#send_textarea').fill('What should I bring?');
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
    await page.locator('#send_but').click();
    await expect(page.locator('.mes_text').last()).toHaveText('Bring sunglasses.');
    expect(getToolResultIds(requests[4]), 'later prompt with the swipe in history').toEqual([originalCall.id, call.id]);

    const afterDelete = await page.evaluate(async () => {
        const { chat, deleteSwipe } = await import('./script.js');
        const messageId = chat.findIndex(message => message.swipes?.length === 2);
        await deleteSwipe(1, messageId);
        const { mes, swipes, extra, swipe_info } = chat[messageId];
        return { mes, swipes, active: extra?.swipe_tool_calls, stored: swipe_info.map(info => info.extra?.swipe_tool_calls) };
    });
    expect(afterDelete, 'deleting the swipe removes its tool calls').toEqual({ mes: 'Original greeting', swipes: ['Original greeting'], active: undefined, stored: [undefined] });
}
