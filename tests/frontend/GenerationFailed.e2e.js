import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Failed generations', () => {
    test.beforeEach(testSetup.goST);

    for (const stream of [false, true]) {
        test(`tells extensions why the request failed (streaming: ${stream})`, async ({ page }) => {
            await setupChat(page, stream, route => route.fulfill({ status: 429, json: { error: { message: 'Too many requests.' } } }));

            await send(page, 'Hello');

            await expect.poll(() => getFailures(page)).toEqual([{ type: 'normal', message: 'Too many requests.', isError: true }]);
            await expect(page.locator('.toast-error')).toHaveText(/Too many requests\./);
        });

        test(`does not report a stopped reply (streaming: ${stream})`, async ({ page }) => {
            await setupChat(page, stream, () => { });

            await send(page, 'Hello');
            await page.waitForRequest('**/api/backends/chat-completions/generate');
            await page.locator('#mes_stop').click();

            await page.waitForFunction(() => window.ended);
            await expect(page.locator('#mes_stop')).toBeHidden();
            expect(await getFailures(page)).toEqual([]);
        });
    }

    test('reports an error within a stream and keeps what arrived', async ({ page }) => {
        let saved;
        page.on('request', request => {
            if (request.url().endsWith('/api/chats/save')) saved = request.postDataJSON().chat.at(-1).mes;
        });
        await setupChat(page, true, route => fulfillStream(route, [
            { type: 'message_start', message: { id: 'not an error' } },
            { choices: [{ index: 0, delta: { content: 'The lamp went' } }] },
            { error: { message: 'Provider disconnected.' } },
            { choices: [{ index: 0, delta: { content: ' out.' } }] },
        ]));

        await send(page, 'Hello');

        await expect.poll(() => getFailures(page)).toEqual([{ type: 'normal', message: 'Provider disconnected.', isError: true }]);
        await expect(page.locator('.last_mes .mes_text')).toHaveText('The lamp went');
        await expect(page.locator('.toast-error')).toHaveText(/Provider disconnected\./);
        await expect.poll(() => saved, 'saved chat').toBe('The lamp went');
    });

    test('reports once when the reply fails after a tool call', async ({ page }) => {
        let requests = 0;
        await setupChat(page, true, route => requests++
            ? route.fulfill({ status: 500, json: { error: { message: 'Out of service.' } } })
            : fulfillStream(route, [{ choices: [{ index: 0, delta: { content: 'One moment.', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'look', arguments: '{}' } }] } }] }]));
        await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({
            name: 'look', description: 'Test tool.', parameters: { type: 'object', properties: {} }, action: () => 'A lamp.',
        }));

        await send(page, 'Hello');

        await expect.poll(() => getFailures(page)).toEqual([{ type: 'normal', message: 'Out of service.', isError: true }]);
        expect(requests).toBe(2);
        await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
        expect(await getFailures(page)).toHaveLength(1);
    });
});

async function send(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
}

function getFailures(page) {
    return page.evaluate(() => window.failures);
}

function fulfillStream(route, events) {
    const body = [...events.map(event => JSON.stringify(event)), '[DONE]'].map(data => `data: ${data}\n\n`).join('');
    return route.fulfill({ contentType: 'text/event-stream', body });
}

async function setupChat(page, stream, answer) {
    await page.route('**/api/backends/chat-completions/generate', answer);
    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding')
        || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('Test user');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    await page.evaluate(async stream => {
        const { changeMainAPI, newAssistantChat, setOnlineStatus } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        await newAssistantChat({ temporary: false });
        changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_model: 'test-model', stream_openai: stream, function_calling: true });
        setOnlineStatus('Valid');

        const { eventSource, eventTypes } = SillyTavern.getContext();
        window.failures = [];
        eventSource.on(eventTypes.GENERATION_FAILED, ({ type, message, error }) => window.failures.push({ type, message, isError: error instanceof Error }));
        eventSource.on(eventTypes.GENERATION_ENDED, () => { window.ended = true; });
    }, stream);
}
