import { expect, test } from '@playwright/test';
import { createMcpHttpServer } from '../util/mcp-server.js';
import { getPrompt, send, setupToolCallChat, toolCall, WEATHER_TOOL } from './tool-call-test-utils.js';

const OPTIONS = [{ label: 'Left', description: 'Dark, with a cold draft' }, { label: 'Right' }];

test.describe('Questions of tools', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/');
    });

    const card = page => page.locator('.tool_ask');
    const lastText = page => page.locator('.last_mes .mes_text').last();
    const askUser = (id, parameters) => ({ tool_calls: [toolCall(id, 'ask_user', parameters)] });
    const allowQuestions = page => page.evaluate(async () => (await import('./scripts/tool-access.js')).setToolState('tool:ask_user', 'always'));

    test('come from the model only after the user turned them on', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [{ content: 'Hello.' }, { content: 'Hello again.' }]);
        await send(page, 'Hi.');
        await expect(lastText(page)).toContainText('Hello.');
        await allowQuestions(page);
        await send(page, 'Hi again.');
        await expect(lastText(page)).toContainText('Hello again.');
        expect(requests.map(request => request.tools.some(tool => tool.function.name === 'ask_user'))).toEqual([false, true]);
    });

    test('are answered with one click, or with own words', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            askUser('call_1', { question: 'Which door?', options: OPTIONS }),
            askUser('call_2', { question: 'And then?', options: OPTIONS }),
            { content: 'You go on.' },
        ]);
        await allowQuestions(page);
        await send(page, 'I enter the cave.');

        await expect(page.locator('.last_mes .tool_ask')).toContainText('Which door?');
        await expect(card(page)).toContainText('Dark, with a cold draft');
        await card(page).getByRole('button', { name: 'Left' }).click();

        await expect(card(page)).toContainText('And then?');
        await card(page).getByLabel('Your own answer').fill('I light a torch');
        await card(page).getByLabel('Your own answer').press('Enter');

        await expect(lastText(page)).toContainText('You go on.');
        await expect(card(page)).toHaveCount(0);
        expect(getPrompt(requests[2]).filter(x => x.startsWith('result'))).toEqual(['result call_1: The user answered: Left', 'result call_2: The user answered: I light a torch']);
    });

    test('appear in the message where they are asked, and stay there with the answer', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { reasoning_content: 'A cave needs a choice.', ...askUser('call_1', { question: 'Which door?', options: OPTIONS }) },
            { content: 'The left door creaks open.', ...askUser('call_2', { question: 'Who goes first?' }) },
            { content: 'The bard goes first.' },
        ]);
        await allowQuestions(page);
        await send(page, 'I enter the cave.');
        const steps = page.locator('.last_mes .mes_swipe_tool_calls');

        // Before anything is written
        await expect(steps.locator('.tool_ask')).toContainText('Which door?');
        await card(page).getByRole('button', { name: 'Left' }).click();

        // In the middle of the text. What the user typed survives when the message is drawn again.
        await expect(steps.locator('.tool_ask')).toContainText('Who goes first?');
        await expect(steps).toContainText(/Which door\?\s*Left[^]*The left door creaks open\.[^]*Who goes first\?/);
        await card(page).getByLabel('Your answer').fill('The bard');
        await page.evaluate(() => {
            const { chat, updateMessageBlock } = SillyTavern.getContext();
            updateMessageBlock(chat.length - 1, chat.at(-1));
        });
        await expect(steps.getByLabel('Your answer')).toHaveValue('The bard');
        await steps.getByLabel('Your answer').press('Enter');

        await expect(lastText(page)).toContainText('The bard goes first.');
        await expect(steps).toContainText(/Which door\?\s*Left[^]*The left door creaks open\.[^]*Who goes first\?\s*The bard/);
        expect(JSON.stringify(requests[2].messages)).not.toContain('questions');
    });

    test('look like a message of the chat when the model asks them', async ({ page }) => {
        await setupToolCallChat(page, true, [askUser('call_1', { question: '*She stops.* "Which door?"', options: OPTIONS }), { content: 'You go on.' }]);
        await allowQuestions(page);
        await send(page, 'I enter the cave.');
        await expect(card(page).locator('em')).toHaveText('She stops.');
        await expect(card(page).locator('q')).toHaveText('"Which door?"');
        await card(page).getByRole('button', { name: 'Left' }).click();

        await expect(lastText(page)).toContainText('You go on.');
        await expect(page.locator('.last_mes .tool_call_line summary')).toHaveText(/She stops\. "Which door\?"\s*Left/);
        await expect(page.locator('.last_mes .tool_call_line summary')).not.toContainText('*');
    });

    test('lead the user back when they are out of view', async ({ page }) => {
        await setupToolCallChat(page, true, [askUser('call_1', { question: 'Which door?', options: OPTIONS }), { content: 'You go on.' }]);
        await allowQuestions(page);
        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions(`/comment ${'A long story.<br>'.repeat(200)}`));
        await send(page, 'I enter the cave.');
        await expect(card(page)).toBeInViewport();

        const hint = page.getByText('A question is waiting for you');
        await expect(hint).toBeHidden();
        await page.locator('#chat').evaluate(chat => chat.scrollTo(0, 0));
        await hint.click();
        await expect(card(page)).toBeInViewport();
        await expect(hint).toBeHidden();
    });

    test('can allow several answers, or be skipped', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            askUser('call_1', { question: 'What do you pack?', options: [{ label: 'Rope' }, { label: 'Lamp' }, { label: 'Map' }], multiple: true }),
            askUser('call_2', { question: 'Anything else?' }),
            { content: 'Off you go.' },
        ]);
        await allowQuestions(page);
        await send(page, 'I pack my things.');

        await card(page).getByLabel('Rope').check();
        await card(page).getByLabel('Map').check();
        await card(page).getByRole('button', { name: 'Send' }).click();
        await expect(card(page)).toContainText('Anything else?');
        await card(page).getByRole('button', { name: 'Skip' }).click();

        await expect(lastText(page)).toContainText('Off you go.');
        expect(getPrompt(requests[2]).filter(x => x.startsWith('result'))).toEqual(['result call_1: The user answered: Rope, Map', 'result call_2: The user skipped the question.']);
    });

    test('close when the user stops the reply', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [askUser('call_1', { question: 'Which door?', options: OPTIONS }), { content: 'Went on anyway.' }]);
        await allowQuestions(page);
        await send(page, 'I enter the cave.');
        await expect(card(page)).toBeVisible();
        await page.locator('#mes_stop').click();
        await expect(card(page)).toHaveCount(0);
        expect(requests).toHaveLength(1);
    });

    test('leave the tool alone when the user stops the reply instead of allowing it', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [{ tool_calls: [toolCall('call_1')] }, { content: 'All right.' }]);
        await page.evaluate(async tool => (await import('./scripts/tool-access.js')).setToolRule(`tool:${tool}`, tool, 'ask'), WEATHER_TOOL);
        await send(page, 'How is the weather?');
        await expect(card(page)).toBeVisible();
        await page.locator('#mes_stop').click();
        await expect(card(page)).toHaveCount(0);

        await send(page, 'Never mind.');
        await expect(lastText(page)).toContainText('All right.');
        expect(getPrompt(requests[1]).find(x => x.startsWith('result'))).toBe('result call_1: The user stopped the reply, so this tool was not run.');
        expect(await page.evaluate(() => window['toolRuns'])).toBe(0);
    });

    test('can be asked by tools of extensions', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        const answer = page.evaluate(async () => {
            const { ToolManager } = await import('./scripts/tool-calling.js');
            SillyTavern.getContext().registerFunctionTool({
                name: 'pick_color', displayName: 'Pick a color', description: 'Picks a color.', parameters: { type: 'object', properties: {} },
                action: async (_args, { ask }) => JSON.stringify(await ask({ question: 'Which color?', options: ['Red', { value: '#00f', label: 'Blue' }] })),
            });
            return await ToolManager.invokeFunctionTool('pick_color', {});
        });
        await expect(card(page)).toContainText('Pick a color');
        await expect(card(page).getByRole('textbox')).toHaveCount(0);
        await card(page).getByRole('button', { name: 'Blue' }).click();
        expect(await answer).toBe('"#00f"');
    });

    test.describe('from an MCP server', () => {
        let server;
        let name;

        test.beforeEach(async ({ page }) => {
            server = createMcpHttpServer();
            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            name = `Test harbour ${server.address().port}`;
            await setupToolCallChat(page, true, []);
        });

        test.afterEach(async ({ page }) => {
            await page.evaluate(async name => {
                const { deleteMcpConnection, getMcpConnections } = await import('./scripts/mcp.js');
                const connection = getMcpConnections().find(x => x.name === name);
                if (connection) await deleteMcpConnection(connection.id);
            }, name);
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        });

        const callAskTool = (page, question) => {
            server.mcp.question = question;
            return page.evaluate(async ({ name, url }) => {
                const { refreshMcpTools, saveMcpConnection } = await import('./scripts/mcp.js');
                const { setToolRule } = await import('./scripts/tool-access.js');
                const { ToolManager } = await import('./scripts/tool-calling.js');
                const { id } = await saveMcpConnection({ name, type: 'http', url });
                setToolRule(id, 'ask', 'free');
                await refreshMcpTools(id);
                return String(await ToolManager.invokeFunctionTool('ask', {}));
            }, { name, url: `http://127.0.0.1:${server.address().port}` });
        };

        test('can have several fields, which are checked', async ({ page }) => {
            const answer = callAskTool(page, {
                message: 'Book a berth',
                requestedSchema: {
                    type: 'object',
                    required: ['ship', 'nights'],
                    properties: {
                        ship: { type: 'string', title: 'Ship' },
                        nights: { type: 'integer', title: 'Nights', minimum: 1, maximum: 7 },
                        dock: { type: 'string', title: 'Dock', oneOf: [{ const: 'n', title: 'North' }, { const: 's', title: 'South' }], default: 'n' },
                        extras: { type: 'array', title: 'Extras', items: { type: 'string', enum: ['Water', 'Power'] } },
                        insured: { type: 'boolean', title: 'Insured' },
                        mail: { type: 'string', format: 'email', title: 'Mail' },
                    },
                },
            });
            await expect(card(page)).toContainText(name);
            await card(page).getByLabel('Ship').fill('Albatross');
            await card(page).getByLabel('Nights').fill('9');
            await card(page).getByRole('button', { name: 'Send' }).click();
            await expect(card(page)).toBeVisible();

            await card(page).getByLabel('Nights').fill('3');
            await card(page).getByLabel('South').check();
            await card(page).getByLabel('Power').check();
            await card(page).getByLabel('Insured').check();
            await card(page).getByRole('button', { name: 'Send' }).click();
            expect(JSON.parse(await answer)).toEqual({ action: 'accept', content: { ship: 'Albatross', nights: 3, dock: 's', extras: ['Power'], insured: true } });
        });

        test('can send the user to a page', async ({ page }) => {
            const url = 'https://harbour.example/pay?berth=3';
            const answer = callAskTool(page, { mode: 'url', message: 'Pay for the berth', url, elicitationId: 'payment' });
            await expect(card(page)).toContainText(url);
            await expect(card(page).getByRole('button', { name: 'Open page' })).toHaveAttribute('href', url);
            await card(page).getByRole('button', { name: 'Continue' }).click();
            expect(JSON.parse(await answer)).toMatchObject({ action: 'accept' });
        });
    });
});
