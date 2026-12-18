import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';
import { addOldToolTurn, setupToolCallChat, toolCall } from './tool-call-test-utils.js';

const call = toolCall('call_weather');
const ORIGINAL_CALL_ID = 'call_original';

test.describe('Swiping a reply in a chat where earlier tool calls are a message of their own', () => {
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
                { content: 'A different greeting' },
                { content: 'Bring sunglasses.' },
            ]);

            await addOldToolTurn(page, ORIGINAL_CALL_ID, 'Original greeting');
            await page.locator('.mes').filter({ hasText: 'Original greeting' }).locator('.swipe_right').click();
            await expect(page.locator('.last_mes .mes_text')).toHaveText('A different greeting');
            await expect(page.locator('.last_mes .swipes-counter')).toHaveText('2/2');
            expect.soft(getToolResultIds(requests[0]), 'prompt for the new swipe').toEqual([ORIGINAL_CALL_ID]);

            await page.locator('#send_textarea').fill('What should I bring?');
            await page.locator('#send_but').click();
            await expect(page.locator('.mes_text').last()).toHaveText('Bring sunglasses.');
            expect(getToolResultIds(requests[1]), 'later prompt with the text-only swipe in history').toEqual([ORIGINAL_CALL_ID]);
        });
    }
});

for (const stream of [false, true]) {
    test(`Writing only the answer again keeps the tool calls (streaming: ${stream})`, async ({ page }) => {
        await testSetup.goST({ page });
        const requests = await setupToolCallChat(page, stream, [
            { content: 'Let me look.', tool_calls: [call] },
            { content: 'It is sunny.' },
            { content: 'Bring sunglasses.' },
            { content: 'Wear a hat.' },
        ]);
        await page.locator('#send_textarea').fill('How is the weather?');
        await page.locator('#send_but').click();
        const reply = page.locator('.last_mes');
        await expect(reply.locator('.mes_text')).toHaveText('It is sunny.');
        await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());

        await reply.locator('.extraMesButtonsHint').click();
        await reply.locator('.mes_swipe_after_tools').click();
        await expect(reply.locator('.mes_text')).toHaveText('Bring sunglasses.');
        await expect(reply.locator('.swipes-counter')).toHaveText('2/2');
        await expect(reply.locator('.mes_swipe_tool_calls')).toContainText(/Let me look\.\s*get_weather/);
        expect(requests[2].messages).toEqual(requests[1].messages);

        // Also from a swipe that is not the last one
        await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
        await reply.locator('.swipe_left').click();
        await expect(reply.locator('.mes_text')).toHaveText('It is sunny.');
        await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/swipe keepTools=true await=true'));
        await expect(reply.locator('.mes_text')).toHaveText('Wear a hat.');
        await expect(reply.locator('.swipes-counter')).toHaveText('3/3');

        expect(await page.evaluate(() => window['toolRuns'])).toBe(1);
        const stored = await page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipe_info.map(info => info.extra.swipe_tool_calls?.length));
        expect(stored).toEqual([1, 1, 1]);
    });
}

function getToolResultIds(request) {
    return request.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id);
}

async function checkToolCallSwipe(page, stream) {
    const requests = await setupToolCallChat(page, stream, [
        { content: '', tool_calls: [call] },
        { content: 'It is sunny.' },
        { content: 'Bring sunglasses.' },
    ]);

    await addOldToolTurn(page, ORIGINAL_CALL_ID, 'Original greeting');
    const original = page.locator('.mes').filter({ hasText: 'Original greeting' });
    await original.locator('.swipe_right').click();
    await expect(page.locator('.mes_text').last()).toHaveText('It is sunny.');
    expect(requests).toHaveLength(2);
    expect(getToolResultIds(requests[0])).toEqual([ORIGINAL_CALL_ID]);
    expect(requests[1].messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'tool', tool_call_id: call.id, content: expect.stringContaining('Sunny') }),
    ]));
    expect.soft(getToolResultIds(requests[1]), 'swipe continuation prompt').toEqual([ORIGINAL_CALL_ID, call.id]);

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
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveText('get_weather');
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
    await swiped.locator('.swipe_left').click();
    await expect(swiped.locator('.mes_text')).toHaveText('Original greeting');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveCount(0);
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
    await swiped.locator('.swipe_right').click();
    await expect(swiped.locator('.mes_text')).toHaveText('It is sunny.');
    await expect(swiped.locator('.mes_swipe_tool_calls summary')).toHaveText('get_weather');

    await page.locator('#send_textarea').fill('What should I bring?');
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
    await page.locator('#send_but').click();
    await expect(page.locator('.mes_text').last()).toHaveText('Bring sunglasses.');
    expect(getToolResultIds(requests[2]), 'later prompt with the swipe in history').toEqual([ORIGINAL_CALL_ID, call.id]);

    const afterDelete = await page.evaluate(async () => {
        const { chat, deleteSwipe } = await import('./script.js');
        const messageId = chat.findIndex(message => message.swipes?.length === 2);
        await deleteSwipe(1, messageId);
        const { mes, swipes, extra, swipe_info } = chat[messageId];
        return { mes, swipes, active: extra?.swipe_tool_calls, stored: swipe_info.map(info => info.extra?.swipe_tool_calls) };
    });
    expect(afterDelete, 'deleting the swipe removes its tool calls').toEqual({ mes: 'Original greeting', swipes: ['Original greeting'], active: undefined, stored: [undefined] });
}
