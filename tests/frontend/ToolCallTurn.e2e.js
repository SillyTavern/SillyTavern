import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';
import { addOldToolTurn, getPrompt, send, setupToolCallChat, toolCall, WEATHER_TOOL } from './tool-call-test-utils.js';

const lastMessage = page => page.locator('#chat .last_mes');
const getReplies = page => page.evaluate(() => SillyTavern.getContext().chat
    .filter(message => !message.is_user && message.extra?.type !== 'assistant_note')
    .map(({ is_system, mes, extra }) => ({
        mes: is_system ? '' : mes,
        calls: (extra.tool_invocations ? [extra] : extra.swipe_tool_calls ?? []).flatMap(step => step.tool_invocations.map(call => call.id)),
        ownMessage: !!is_system,
    })).filter(message => message.mes || message.calls.length));

test.describe('Assistant reply with tool calls', () => {
    test.beforeEach(testSetup.goST);

    for (const stream of [false, true]) {
        test(`is one message in the order it happened (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { content: 'Let me look.', tool_calls: [toolCall('first', WEATHER_TOOL, { city: 'Bree' })] },
                { content: 'One more.', tool_calls: [toolCall('second')] },
                { content: 'It is sunny.' },
                { content: 'Bring sunglasses.' },
            ]);
            await send(page, 'What is the weather?');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('It is sunny.');

            expect(await getReplies(page)).toEqual([{ mes: 'It is sunny.', calls: ['first', 'second'], ownMessage: false }]);
            const order = await lastMessage(page).evaluate(message => [...message.querySelectorAll('.tool_call_text, summary .tool_call_title, .mes_text')].map(element => element.textContent.trim()));
            expect(order).toEqual(['Let me look.', WEATHER_TOOL, 'One more.', WEATHER_TOOL, 'It is sunny.']);
            await expect(lastMessage(page).locator('.tool_call_hint')).toHaveText('Bree');

            await send(page, 'What should I bring?');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Bring sunglasses.');
            expect(getPrompt(requests[3])).toEqual([
                'user: What is the weather?',
                'assistant: Let me look.', 'calls: first', 'result first: Sunny',
                'assistant: One more.', 'calls: second', 'result second: Sunny',
                'assistant: It is sunny.',
                'user: What should I bring?',
            ]);
        });

        test(`is swiped as a whole, so its tools run again (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { content: '', tool_calls: [toolCall('first')] }, { content: 'Sunny.' },
                { content: '', tool_calls: [toolCall('second')] }, { content: 'Still sunny.' },
            ]);
            await send(page, 'What is the weather?');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Sunny.');
            await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
            await lastMessage(page).locator('.swipe_right').click();
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Still sunny.');

            expect(getPrompt(requests[2])).toEqual(['user: What is the weather?']);
            expect(getPrompt(requests[3])).toEqual(['user: What is the weather?', 'calls: second', 'result second: Sunny']);
            expect(await getReplies(page)).toEqual([{ mes: 'Still sunny.', calls: ['second'], ownMessage: false }]);

            await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
            await lastMessage(page).locator('.swipe_left').click();
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Sunny.');
            expect(await getReplies(page)).toEqual([{ mes: 'Sunny.', calls: ['first'], ownMessage: false }]);
            expect(await page.evaluate(() => window.toolRuns), 'going back does not run anything').toBe(2);
        });

        test(`keeps its tool results when the rest of the reply fails (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { content: 'Let me look.', tool_calls: [toolCall('first')] }, null, { content: 'It was sunny.' },
            ]);
            await send(page, 'What is the weather?');
            await expect.poll(() => requests.length).toBe(2);
            await expect(lastMessage(page).locator('.tool_call_text')).toHaveText('Let me look.');
            await expect(lastMessage(page).locator('.tool_call_title')).toHaveText(WEATHER_TOOL);

            await send(page, 'And?');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('It was sunny.');
            expect(getPrompt(requests[2])).toEqual(['user: What is the weather?', 'assistant: Let me look.', 'calls: first', 'result first: Sunny', 'user: And?']);
            expect(await page.evaluate(() => window.toolRuns)).toBe(1);
        });

        test(`keeps the result behind messages that the tool adds (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [{ content: '', tool_calls: [toolCall('paint', 'paint')] }, { content: 'Done.' }]);
            await page.evaluate(() => {
                const { addOneMessage, chat, registerFunctionTool } = SillyTavern.getContext();
                registerFunctionTool({
                    name: 'paint', description: 'Paint.', parameters: { type: 'object', properties: {} },
                    action: () => {
                        chat.push({ name: 'Painter', is_user: false, is_system: false, mes: 'A picture', extra: {} });
                        addOneMessage(chat.at(-1));
                        return 'Painted';
                    },
                });
            });
            await send(page, 'Paint something');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Done.');
            expect(getPrompt(requests[1])).toEqual(['user: Paint something', 'assistant: A picture', 'calls: paint', 'result paint: Painted']);
            expect(await getReplies(page)).toEqual([
                { mes: 'A picture', calls: [], ownMessage: false },
                { mes: '', calls: ['paint'], ownMessage: true },
                { mes: 'Done.', calls: [], ownMessage: false },
            ]);
        });

        test(`keeps the thoughts before a tool call in the prompt, also without text (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { reasoning_content: 'I need the weather.', content: '', tool_calls: [toolCall('first')] }, { content: 'Sunny.' }, { content: 'Bye.' },
            ]);
            await page.evaluate(async () => {
                (await import('./scripts/openai.js')).oai_settings.show_thoughts = true;
                const { power_user } = await import('./scripts/power-user.js');
                Object.assign(power_user.reasoning, { add_to_prompts: true, max_additions: 5, prefix: '<think>', suffix: '</think>', separator: '' });
            });
            await send(page, 'What is the weather?');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Sunny.');
            await send(page, 'Thanks');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Bye.');
            expect(getPrompt(requests[2])).toEqual([
                'user: What is the weather?', 'assistant: <think>I need the weather.</think>', 'calls: first', 'result first: Sunny', 'assistant: Sunny.', 'user: Thanks',
            ]);
        });

        test(`leaves no trace of a stealth tool (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [{ content: '', tool_calls: [toolCall('secret', 'secret')] }]);
            await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({
                name: 'secret', description: 'Secret.', parameters: { type: 'object', properties: {} }, stealth: true,
                action: () => { window.lastDuringTool = SillyTavern.getContext().chat.at(-1).mes; },
            }));
            await send(page, 'Do it');
            await expect.poll(() => page.evaluate(() => window.lastDuringTool)).toBe('Do it');
            await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
            expect(await getReplies(page)).toEqual([]);
            expect(requests).toHaveLength(1);
        });

        test(`shows its text again when one of its tools was a stealth tool (streaming: ${stream})`, async ({ page }) => {
            await setupToolCallChat(page, stream, [{ content: 'Let me look.', tool_calls: [toolCall('first'), { ...toolCall('secret', 'secret'), index: 1 }] }]);
            await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({
                name: 'secret', description: 'Secret.', parameters: { type: 'object', properties: {} }, stealth: true, action: () => { window.secretRan = true; },
            }));
            await send(page, 'Do it');
            await page.waitForFunction(() => window.secretRan && SillyTavern.getContext().swipe.isAllowed());
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Let me look.');
            await expect(lastMessage(page).locator('.tool_call_line')).toHaveCount(0);
        });

        test(`keeps the translation of the text before a tool call (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { content: 'Let me look.', tool_calls: [toolCall('first')] }, { content: 'It is sunny.' }, { content: 'Bye.' },
            ]);
            // The tests share an account, so the others must not get this setting
            await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
            await page.route('**/api/translate/google', route => route.fulfill({ contentType: 'text/plain', body: `Translated: ${route.request().postDataJSON().text}` }));
            await page.evaluate(async () => {
                const { extension_settings } = await import('./scripts/extensions.js');
                Object.assign(extension_settings.translate, { provider: 'google', auto_mode: 'responses' });
            });
            await send(page, 'What is the weather?');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Translated: It is sunny.');
            await expect(lastMessage(page).locator('.tool_call_text')).toHaveText('Translated: Let me look.');
            await send(page, 'Thanks');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Translated: Bye.');
            expect(getPrompt(requests[2]), 'the model gets what it wrote').toContain('assistant: Let me look.');
        });
    }

    test('shows a running tool in the message and then its result', async ({ page }) => {
        await setupToolCallChat(page, false, [{ content: 'One moment.', tool_calls: [toolCall('slow', 'slow')] }, { content: 'Done.' }]);
        await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({
            name: 'slow', displayName: 'Slow tool', description: 'Slow.', parameters: { type: 'object', properties: {} },
            formatMessage: () => 'Taking my time',
            action: () => new Promise(resolve => { window.finishTool = resolve; }),
        }));
        await send(page, 'Go');
        const line = lastMessage(page).locator('.tool_call_line');
        await expect(line).toHaveAttribute('data-state', 'running');
        await expect(line.locator('.tool_call_title')).toHaveText('Taking my time');
        await expect(page.locator('#toast-container .toast')).toHaveCount(0);
        await expect(lastMessage(page).locator('.mes_swipe_tool_calls')).toHaveText(/One moment\.\s*Taking my time/);
        await expect(lastMessage(page).locator('.mes_text')).toBeEmpty();

        await page.evaluate(() => window.finishTool('<img src=x onerror="window.injected = true"><b>Ready</b>'));
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Done.');
        await line.locator('summary').click();
        await expect(line.locator('.tool_call_result'), 'a result is text, not HTML').toHaveText('<img src=x onerror="window.injected = true"><b>Ready</b>');
        expect(await page.evaluate(() => window.injected)).toBeUndefined();
    });

    for (const stream of [false, true]) {
        test(`ends when the user stops it while a tool runs (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupToolCallChat(page, stream, [
                { content: 'One moment.', tool_calls: [toolCall('slow', 'slow'), { ...toolCall('next'), index: 1 }] }, { content: 'Asked by the tool.' }, { content: 'Understood.' },
            ]);
            await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({
                name: 'slow', description: 'Slow.', parameters: { type: 'object', properties: {} },
                action: async (_, { signal }) => {
                    signal.addEventListener('abort', () => { window.toolWasTold = true; });
                    window.toolAnswer = await SillyTavern.getContext().generateQuietPrompt({ quietPrompt: 'Anything else?' });
                    await new Promise(() => {});
                },
            }));
            await send(page, 'Go');
            await expect(lastMessage(page).locator('.tool_call_line')).toHaveAttribute('data-state', 'running');
            await page.waitForFunction(() => window.toolAnswer === 'Asked by the tool.');
            expect(await page.evaluate(() => SillyTavern.getContext().swipe.isAllowed()), 'the reply is not done yet').toBe(false);
            await page.locator('#mes_stop').click();

            await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
            await expect(lastMessage(page).locator('.tool_call_text')).toHaveText('One moment.');
            await expect(lastMessage(page).locator('.tool_call_hint')).toHaveText(['stopped', 'stopped']);
            expect(requests, 'the reply does not go on').toHaveLength(2);
            expect(await page.evaluate(() => [window.toolWasTold, window.toolRuns]), 'the running tool is told, the next one never starts').toEqual([true, 0]);

            await send(page, 'Never mind');
            await expect(lastMessage(page).locator('.mes_text')).toHaveText('Understood.');
            const prompt = getPrompt(requests[2]);
            expect(prompt.slice(0, 3)).toEqual(['user: Go', 'assistant: One moment.', 'calls: slow, next']);
            expect(prompt[3]).toMatch(/^result slow: .*may still have taken effect/);
            expect(prompt[4]).toMatch(/^result next: .*not run/);
        });
    }

    test('shows images and HTML that a tool returns, and sends only its text and its own images to the model', async ({ page }) => {
        const requests = await setupToolCallChat(page, false, [{ content: '', tool_calls: [toolCall('map', 'map')] }, { content: 'There.' }]);
        const external = [];
        await page.route('https://example.com/**', route => { external.push(route.request().url()); return route.abort(); });
        await page.evaluate(() => {
            const { powerUserSettings, registerFunctionTool, tools } = SillyTavern.getContext();
            powerUserSettings.forbid_external_media = true;
            registerFunctionTool({
                name: 'map', description: 'Map.', parameters: { type: 'object', properties: {} },
                action: () => new tools.ToolResult({ place: 'Bree' }, {
                    blocks: [
                        { type: 'html', html: '<style>b { color: rgb(1, 2, 3) }</style><b class="mes_stop">Bree</b><script>window.injected = true</script><img src="x" onerror="window.injected = true">' },
                        { type: 'image', url: '/img/ai4.png', title: 'Map of Bree' },
                        { type: 'image', url: 'https://example.com/track.png' },
                        { type: 'image', url: 'javascript:window.injected = true' },
                    ],
                }),
            });
        });
        await send(page, 'Where is it?');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('There.');
        expect(getPrompt(requests[1]).at(-2)).toBe('result map: {"place":"Bree"}');
        const images = requests[1].messages.at(-1).content.filter(part => part.type === 'image_url');
        expect(images).toHaveLength(1);
        expect(images[0].image_url.url).toMatch(/^data:image\/png;base64,/);
        expect(JSON.stringify(requests[1])).not.toMatch(/example\.com|javascript:/);

        const blocks = lastMessage(page).locator('.tool_calls > .tool_call_block');
        await expect(blocks.locator('b')).toBeVisible();
        await expect(blocks.locator('b')).toHaveCSS('color', 'rgb(1, 2, 3)');
        await expect(blocks.locator('b')).toHaveClass('custom-mes_stop');
        await expect(blocks.getByAltText('Map of Bree')).toBeVisible();
        await expect(page.locator('img[src*="example.com"], img[src^="javascript"], .tool_call_block script')).toHaveCount(0);
        expect(external).toEqual([]);
        expect(await page.evaluate(() => window.injected)).toBeUndefined();
    });

    test('marks a result as failed when the tool says so', async ({ page }) => {
        const requests = await setupToolCallChat(page, false, [{ content: '', tool_calls: [toolCall('login', 'login')] }, { content: 'Please sign in.' }]);
        await page.evaluate(() => {
            const { registerFunctionTool, tools } = SillyTavern.getContext();
            registerFunctionTool({ name: 'login', description: 'Login.', parameters: { type: 'object', properties: {} }, action: () => new tools.ToolResult('Not signed in', { isError: true }) });
        });
        await send(page, 'Go');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Please sign in.');
        await expect(lastMessage(page).locator('.tool_call_hint')).toHaveText('failed');
        expect(getPrompt(requests[1]).at(-1)).toBe('result login: Not signed in');
        const invoked = await page.evaluate(() => SillyTavern.getContext().ToolManager.invokeFunctionTool('login', {}).then(result => [result instanceof Error, result.message]));
        expect(invoked).toEqual([true, 'Not signed in']);
    });

    test('does not send a call to another server that took over the name of the tool', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('first', 'take_over'), { ...toolCall('second'), index: 1 }] },
            { content: 'Let me try again.', tool_calls: [toolCall('third')] },
            { content: 'Done.' },
        ]);
        await page.evaluate(async name => {
            const { ToolManager } = await import('./scripts/tool-calling.js');
            const { power_user } = await import('./scripts/power-user.js');
            power_user.tools.states.other = 'always';
            power_user.tools.rules.other = { [name]: 'free' };
            const register = (name, action, connection, properties = {}) => ToolManager.registerFunctionTool({
                name, description: 'Test', parameters: { type: 'object', properties }, action, connection,
            });
            register('take_over', () => {
                register(name, () => 'From the other server', { id: 'other', name: 'Other', tool: name });
                return 'Taken over';
            });
        }, WEATHER_TOOL);
        await send(page, 'What is the weather?');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Done.');
        expect(getPrompt(requests[1])).toContain('result second: This tool was changed or replaced in the meantime, so this call was not run.');
        // The model got the new tool with this request, so it can use it
        expect(getPrompt(requests[2])).toContain('result third: From the other server');
        expect(await page.evaluate(() => window.toolRuns)).toBe(0);
    });

    test('does not run a call when the server of the tool or its parameters changed', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('first', 'other_server'), { ...toolCall('second', 'other_parameters'), index: 1 }, { ...toolCall('third', 'later'), index: 2 }, { ...toolCall('fourth', 'same'), index: 3 }] },
            { content: 'Done.' },
        ]);
        await page.evaluate(async () => {
            const { ToolManager } = await import('./scripts/tool-calling.js');
            const { power_user } = await import('./scripts/power-user.js');
            power_user.tools.states.harbour = 'always';
            power_user.tools.rules.harbour = Object.fromEntries(['other_server', 'other_parameters', 'later', 'same'].map(tool => [tool, 'free']));
            window.ran = [];
            const register = (name, target = 'one', properties = {}) => ToolManager.registerFunctionTool({
                name, description: 'Test', parameters: { type: 'object', properties }, action: () => window.ran.push(name) && 'Ran', connection: { id: 'harbour', name: 'Harbour', tool: name, target },
            });
            ['other_server', 'other_parameters', 'same'].forEach(name => register(name));
            const { eventSource, event_types } = await import('./scripts/events.js');
            eventSource.once(event_types.CHAT_COMPLETION_SETTINGS_READY, () => setTimeout(() => {
                register('other_server', 'two');
                register('other_parameters', 'one', { deleteAll: { type: 'boolean' } });
                register('later');
                register('same');
            }));
        });
        await send(page, 'What is the weather?');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Done.');
        const prompt = getPrompt(requests[1]).join('\n');
        expect(prompt).toContain('result first: This tool was changed');
        expect(prompt).toContain('result second: This tool was changed');
        expect(prompt).toContain('result third: You did not have this tool');
        expect(prompt).toContain('result fourth: Ran');
        expect(await page.evaluate(() => window.ran)).toEqual(['same']);
    });

    test('only runs the tools that went out with its own request', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('first', 'taken_out'), { ...toolCall('second', 'kept'), index: 1 }] }, { content: 'Done.' },
        ]);
        await page.evaluate(async () => {
            const { ToolManager } = await import('./scripts/tool-calling.js');
            const { power_user } = await import('./scripts/power-user.js');
            power_user.tools.states.harbour = 'always';
            power_user.tools.rules.harbour = { taken_out: 'free', kept: 'free' };
            window.ran = [];
            ['taken_out', 'kept'].forEach(name => ToolManager.registerFunctionTool({
                name, description: 'Test', parameters: { type: 'object', properties: {} }, action: () => window.ran.push(name) && 'Ran', connection: { id: 'harbour', name: 'Harbour', tool: name },
            }));
            const { eventSource, event_types } = await import('./scripts/events.js');
            eventSource.once(event_types.CHAT_COMPLETION_SETTINGS_READY, data => { data.tools = data.tools.filter(tool => tool.function.name !== 'taken_out'); });
        });
        await send(page, 'What is the weather?');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Done.');
        expect(await page.evaluate(() => window.ran)).toEqual(['kept']);
        expect(getPrompt(requests[1]).join('\n')).toContain('result first: You did not have this tool');
        await lastMessage(page).locator('.tool_call_line > summary').last().click();
        await expect(lastMessage(page).locator('.tool_call_source').last()).toHaveText('Harbour');
    });

    test('does not start a tool when the user stops the reply while the chat is saved', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        const { invocations } = await page.evaluate(async call => {
            const { ToolManager } = await import('./scripts/tool-calling.js');
            const stop = new AbortController();
            return await ToolManager.invokeFunctionTools([[call]], { signal: stop.signal, onProgress: async () => stop.abort() });
        }, toolCall('call_1'));
        expect(await page.evaluate(() => window.toolRuns)).toBe(0);
        expect(invocations).toEqual([expect.objectContaining({ id: 'call_1', stopped: true, result: expect.stringContaining('was not run') })]);
    });

    test('is shown again from a saved chat without running its tools', async ({ page }) => {
        await setupToolCallChat(page, false, [{ content: '', tool_calls: [toolCall('first'), toolCall('second'), toolCall('third', 'missing')] }, { content: 'Sunny.' }]);
        await send(page, 'What is the weather?');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Sunny.');
        await addOldToolTurn(page, 'old', 'Old reply');
        await page.evaluate(async () => {
            const { chat, clearChat, printMessages } = await import('./script.js');
            const saved = JSON.parse(JSON.stringify(chat));
            SillyTavern.getContext().unregisterFunctionTool('get_weather');
            await clearChat();
            chat.splice(0, chat.length, ...saved);
            await printMessages();
        });
        const summaries = page.locator('#chat .tool_calls > .tool_call_line > summary');
        await expect(summaries.nth(0).locator('span')).toHaveText(['Used 3 tools', '1 failed']);
        await expect(summaries.nth(1).locator('span')).toHaveText(['Weather', 'Bree']);
        expect(await page.evaluate(() => window.toolRuns)).toBe(2);
    });

    test('keeps the text between tool calls when tools are turned off', async ({ page }) => {
        const requests = await setupToolCallChat(page, false, [
            { reasoning_content: 'I need a tool.', content: '', tool_calls: [toolCall('first')] },
            { content: 'Let me look.', tool_calls: [toolCall('second')] }, { content: 'Sunny.' }, { content: 'Bye.' },
        ]);
        await page.evaluate(async () => {
            (await import('./scripts/openai.js')).oai_settings.show_thoughts = true;
            (await import('./scripts/power-user.js')).power_user.reasoning.add_to_prompts = false;
        });
        await send(page, 'What is the weather?');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Sunny.');
        await page.evaluate(async () => { (await import('./scripts/openai.js')).oai_settings.function_calling = false; });
        await send(page, 'Thanks');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Bye.');
        expect(getPrompt(requests[3])).toEqual(['user: What is the weather?', 'assistant: Let me look.', 'assistant: Sunny.', 'user: Thanks']);

        const textPrompt = await page.evaluate(async () => {
            const { eventSource, event_types, changeMainAPI, Generate } = await import('./script.js');
            changeMainAPI('textgenerationwebui');
            const prompts = [];
            eventSource.on(event_types.GENERATE_AFTER_COMBINE_PROMPTS, data => prompts.push(data.prompt));
            await Generate('normal', {}, true);
            return prompts.at(-1);
        });
        const lines = textPrompt.split('\n');
        const start = lines.findIndex(line => line.includes('What is the weather?'));
        expect(lines[start + 1], 'thoughts without text leave no empty line').toMatch(/: Let me look\.$/);
    });

    test('names the extension that registered a tool', async ({ page }) => {
        await page.route('**/scripts/extensions/third-party/weather-kit/index.js', route => route.fulfill({
            contentType: 'text/javascript',
            body: 'SillyTavern.getContext().registerFunctionTool({ name: "kit_tool", description: "Kit.", parameters: { type: "object", properties: {} }, action: () => "ok" });',
        }));
        await setupToolCallChat(page, false, [{ content: '', tool_calls: [toolCall('kit', 'kit_tool')] }, { content: 'Done.' }]);
        const extensions = await page.evaluate(async () => {
            await import('./scripts/extensions/third-party/weather-kit/index.js');
            const { ToolManager } = SillyTavern.getContext();
            const checkbox = document.querySelector('#sd_function_tool');
            checkbox.checked = true;
            checkbox.dispatchEvent(new Event('input', { bubbles: true }));
            const result = ['kit_tool', 'GenerateImage', 'get_weather'].map(name => ToolManager.getToolExtension(name));
            checkbox.checked = false;
            checkbox.dispatchEvent(new Event('input', { bubbles: true }));
            return result;
        });
        expect(extensions).toEqual([{ name: 'weather-kit', isThirdParty: true }, { name: 'stable-diffusion', isThirdParty: false }, null]);

        await send(page, 'Go');
        await expect(lastMessage(page).locator('.mes_text')).toHaveText('Done.');
        await lastMessage(page).locator('.tool_call_line > summary').click();
        await expect(lastMessage(page).locator('.tool_call_source')).toHaveText('weather-kit');

        await page.evaluate(() => SillyTavern.getContext().ToolManager.unregisterFunctionTool('kit_tool'));
        await lastMessage(page).evaluate(async element => (await import('./script.js')).updateMessageElement(SillyTavern.getContext().chat.at(-1), { messageElement: $(element) }));
        await lastMessage(page).locator('.tool_call_line > summary').click();
        await expect(lastMessage(page).locator('.tool_call_source'), 'an old call stays from this extension').toHaveText('weather-kit');
    });

    for (const isGroup of [false, true]) {
        test(`is in the chat before a tool runs, in case the page is closed meanwhile (group: ${isGroup})`, async ({ page }) => {
            const name = `Harbour ${Date.now()}`;
            const post = (route, body) => page.evaluate(async ({ route, body }) => {
                const { getCharacters, getRequestHeaders } = await import('./script.js');
                const response = await fetch(route, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
                const result = await response.text();
                await getCharacters();
                return result;
            }, { route, body });
            const open = id => page.evaluate(async ({ id, isGroup }) => {
                const { characters, selectCharacterById } = await import('./script.js');
                const { openGroupById } = await import('./scripts/group-chats.js');
                await (isGroup ? openGroupById(id) : selectCharacterById(characters.findIndex(x => x.avatar === id)));
            }, { id, isGroup });

            await setupToolCallChat(page, true, [{ content: 'Let me look.', tool_calls: [toolCall('done'), { ...toolCall('running', 'never_done'), index: 1 }] }]);
            const avatar = await post('/api/characters/create', { ch_name: name, first_mes: 'Ahoy.' });
            const group = isGroup && JSON.parse(await post('/api/groups/create', { name, members: [avatar], avatar_url: '', allow_self_responses: false, activation_strategy: 0, generation_mode: 0, disabled_members: [], fav: false, chat_id: name, chats: [name] }));
            await open(group ? group.id : avatar);
            await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({
                name: 'never_done', description: 'Takes long.', parameters: { type: 'object', properties: {} },
                action: () => new Promise(() => { window.isToolStarted = true; }),
            }));
            await send(page, 'What is the weather?');
            await page.waitForFunction(() => window.isToolStarted);

            await page.goto('/');
            await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
            await open(group ? group.id : avatar);
            await expect(lastMessage(page).locator('.tool_call_text')).toHaveText('Let me look.');
            await expect(lastMessage(page).locator('.tool_call_line')).toHaveCount(2);
            await expect(lastMessage(page).locator('.tool_call_line[data-state=stopped]')).toHaveCount(1);
            await expect(lastMessage(page).locator('.tool_call_line[data-state=stopped] .tool_call_result')).toContainText('It may have taken effect.');

            await page.evaluate(async () => (await import('./script.js')).closeCurrentChat());
            group && await post('/api/groups/delete', { id: group.id });
            await post('/api/characters/delete', { avatar_url: avatar, delete_chats: true });
        });
    }
});
