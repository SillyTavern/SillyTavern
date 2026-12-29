export const WEATHER_TOOL = 'get_weather';

/**
 * @param {string} id Call ID
 * @param {string} [name] Tool name
 * @param {object} [parameters] Tool parameters
 * @returns {object} Tool call as a provider sends it
 */
export function toolCall(id, name = WEATHER_TOOL, parameters = {}) {
    return { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(parameters) } };
}

/**
 * Gets the prompt without system messages, in a short form: 'role: content', 'calls: ids' or 'result id: content'.
 * @param {{messages: object[]}} request Request to the provider
 * @returns {string[]} Prompt
 */
export function getPrompt(request) {
    return request.messages.filter(message => message.role !== 'system').map(({ role, content, tool_calls, tool_call_id }) => {
        if (tool_calls) return `calls: ${tool_calls.map(call => call.id).join(', ')}`;
        return tool_call_id ? `result ${tool_call_id}: ${content}` : `${role}: ${content}`;
    });
}

/**
 * Opens a temporary chat with a mock provider. The weather tool counts its runs in `window.toolRuns`.
 * @param {import('@playwright/test').Page} page Page
 * @param {boolean} stream Whether to stream replies
 * @param {(object|null)[]} replies Replies of the provider in order. Null answers with a server error.
 * @returns {Promise<object[]>} Requests to the provider, filled while they arrive
 */
export async function setupToolCallChat(page, stream, replies) {
    const requests = [];
    // Tests that run at the same time share the user, so no test may save its settings
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    await page.route('**/api/backends/chat-completions/generate', async route => {
        const body = route.request().postDataJSON();
        const reply = replies[requests.push(body) - 1];
        if (!reply) {
            await route.fulfill({ status: 500, json: { error: { message: 'Provider is down' } } });
        } else if (body.stream) {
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
    await page.evaluate(async ({ stream, name }) => {
        const { changeMainAPI, newAssistantChat, setOnlineStatus } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        const { ToolManager } = await import('./scripts/tool-calling.js');
        // Another test may have left its choices in the settings of the shared user
        const { power_user } = await import('./scripts/power-user.js');
        power_user.tools = { states: {}, rules: {}, profiles: [], selectedProfile: '' };
        await newAssistantChat({ temporary: true });
        changeMainAPI('openai');
        Object.assign(oai_settings, {
            chat_completion_source: 'custom',
            custom_model: 'tool-test-model',
            stream_openai: stream,
            function_calling: true,
        });
        setOnlineStatus('Valid');
        window.toolRuns = 0;
        ToolManager.registerFunctionTool({
            name,
            description: 'Get the weather.',
            parameters: { type: 'object', properties: {} },
            action: () => {
                window.toolRuns++;
                return 'Sunny';
            },
        });
    }, { stream, name: WEATHER_TOOL });

    return requests;
}

/**
 * Adds a finished turn the way older versions saved it, with the tool calls as a message of their own.
 * @param {import('@playwright/test').Page} page Page
 * @param {string} callId Call ID
 * @param {string} reply Final reply
 */
export async function addOldToolTurn(page, callId, reply) {
    await page.evaluate(async ({ callId, reply, name }) => {
        const { addOneMessage, chat, ensureSwipes } = await import('./script.js');
        const { ToolManager } = await import('./scripts/tool-calling.js');
        const invocations = [{ id: callId, name, displayName: 'Weather', parameters: '{"city":"Bree"}', result: 'Sunny', error: false, signature: null, reasoning: null }];
        const messages = [
            { name: 'User', is_user: true, is_system: false, mes: 'What is the weather?', extra: {} },
            { name: 'SillyTavern System', is_user: false, is_system: true, mes: ToolManager.formatToolInvocationMessage(invocations), extra: { isSmallSys: true, tool_invocations: invocations } },
            { name: 'Assistant', is_user: false, is_system: false, mes: reply, extra: {} },
        ];
        for (const message of messages) {
            chat.push(message);
            ensureSwipes(message);
            addOneMessage(message);
        }
    }, { callId, reply, name: WEATHER_TOOL });
}

/**
 * Sends a message and waits until the last message shows the reply.
 * @param {import('@playwright/test').Page} page Page
 * @param {string} text Message
 */
export async function send(page, text) {
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
}
