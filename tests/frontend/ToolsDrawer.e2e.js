import { expect, test } from '@playwright/test';
import { createMcpHttpServer, PIXEL } from '../util/mcp-server.js';
import { getPrompt, send, setupToolCallChat, toolCall, WEATHER_TOOL } from './tool-call-test-utils.js';

const KEY = 'synthetic-mcp-key';

test.describe('Tools drawer', () => {
    let server;
    let url;
    let name;

    test.beforeEach(async ({ page }) => {
        server = createMcpHttpServer({ key: KEY });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}/`;
        name = `Test harbour ${server.address().port}`;
        await page.goto('/');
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

    const openDrawer = async page => {
        await page.locator('#tools-settings-button .drawer-toggle').click();
        await expect(page.locator('#tools_drawer').getByRole('heading', { name: 'Tools' }).first()).toBeVisible();
    };
    const entry = (page, title) => page.locator('.tools_entry').filter({ has: page.locator('.tools_name', { hasText: title }) });
    const addConnection = async (page, key) => {
        await page.getByRole('button', { name: 'Add connection' }).click();
        await page.locator('#tools_drawer').getByLabel('Address').fill(url);
        await page.locator('#tools_drawer').getByLabel('Login', { exact: true }).selectOption('Key');
        await page.locator('#tools_drawer').getByLabel('Key', { exact: true }).fill(key);
        await page.locator('#tools_drawer').getByLabel('Name').fill(name);
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
    };
    const offeredTools = request => (request.tools ?? []).map(tool => tool.function.name);

    test('adds a connection and gives its tools to the model', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [{ content: 'Hello.' }]);
        await openDrawer(page);
        await addConnection(page, KEY);

        await expect(entry(page, name)).toContainText('6 tools');
        await entry(page, name).getByLabel('How slow may run').selectOption('Off');
        await expect(entry(page, name)).toContainText('5 tools');
        await expect(page.locator('.tools_totals')).toHaveText(/^Every message carries 6 tools, about \d+ tokens\.$/);

        await page.locator('#tools-settings-button .drawer-toggle').click();
        await send(page, 'Good morning.');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Hello.');
        expect(offeredTools(requests[0])).toEqual([WEATHER_TOOL, 'echo', 'fail', 'environment', 'files_read', 'map']);
    });

    test('changes all tools of a connection at once', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await addConnection(page, KEY);
        const all = entry(page, name).getByLabel(`How all tools of ${name} may run`);
        const getRules = () => entry(page, name).locator('.tools_tool select').evaluateAll(selects => selects.slice(1).map(select => select.value));
        await expect(all).toHaveValue('ask');

        await all.selectOption('Runs freely');
        await expect.poll(getRules).toEqual(Array(6).fill('free'));
        await entry(page, name).getByLabel('How slow may run').selectOption('Off');
        await expect(all.locator('option:checked')).toHaveText('Mixed');
        await all.selectOption('Off');
        await expect.poll(getRules).toEqual(Array(6).fill('blocked'));
        await expect(all.locator('option')).toHaveText(['Runs freely', 'Asks first', 'Off']);
    });

    test('shows the icon of a server, and where everything is from', async ({ page }) => {
        server.favicon = PIXEL;
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await addConnection(page, KEY);
        await expect(entry(page, name).locator('.tools_toggle > .tools_image')).toHaveAttribute('src', `data:image/png;base64,${PIXEL}`);
        await expect(entry(page, name).getByTitle('Added by you')).toBeVisible();
        await expect(entry(page, 'Ask the user').getByTitle('Core')).toBeVisible();
    });

    test('shows that a key is wrong and takes a new one', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await addConnection(page, 'wrong');
        await expect(entry(page, name)).toContainText('Login not accepted');

        await entry(page, name).getByRole('button', { name: 'Edit' }).click();
        await expect(page.locator('#tools_drawer').getByLabel('Key', { exact: true })).toHaveValue('');
        await page.locator('#tools_drawer').getByLabel('Key', { exact: true }).fill(KEY);
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(entry(page, name)).toContainText('6 tools');
    });

    test('keeps the form open when something is wrong with it', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        url = 'not an address';
        await addConnection(page, '');
        await expect(page.locator('.tools_form').getByRole('alert')).toHaveText('The address must be a full web address.');
        await expect(page.locator('#tools_drawer').getByLabel('Address')).toHaveValue('not an address');
    });

    test('turns a connection off and removes it', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await addConnection(page, KEY);
        await expect(entry(page, name)).toContainText('6 tools');
        expect(server.sessions.size).toBe(1);

        await page.getByLabel(`When ${name} is active`).selectOption('Off');
        await expect(entry(page, name)).toContainText('Turn it on to see its tools.');
        await expect(page.locator('.tools_totals')).toContainText('1 tool,');
        await expect.poll(() => server.sessions.size).toBe(0);

        await entry(page, name).getByRole('button', { name: 'Remove' }).click();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(entry(page, name)).toHaveCount(0);
    });

    test('turns tools of extensions off, or lets them ask first', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1')] },
            { content: 'No weather then.' },
            { content: 'Still no weather.' },
        ]);
        const weather = entry(page, WEATHER_TOOL);
        await openDrawer(page);
        await weather.locator('.tools_toggle').click();
        await weather.getByLabel(`How ${WEATHER_TOOL} may run`).selectOption('Asks first');
        await page.locator('#tools-settings-button .drawer-toggle').click();

        await send(page, 'How is the weather?');
        await page.locator('.last_mes .tool_ask').getByText('Don\'t run').click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('No weather then.');
        expect(await page.evaluate(() => window['toolRuns'])).toBe(0);

        expect(await page.evaluate(tool => SillyTavern.getContext().executeSlashCommandsWithOptions(`/tools-state state=off ${tool}`).then(x => x.pipe), WEATHER_TOOL)).toBe('off');
        await send(page, 'And now?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Still no weather.');
        // Only this tool: tests that run at the same time can add others
        expect(requests.map(request => offeredTools(request).includes(WEATHER_TOOL))).toEqual([true, true, false]);
    });

    test('lets the model look up tools that are on demand', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'find_tools', { query: 'echo text' })] },
            { tool_calls: [toolCall('call_2', 'echo', { text: 'Ahoy' })] },
            { content: 'It said ahoy.' },
            { content: 'Anything else?' },
        ]);
        await openDrawer(page);
        await addConnection(page, KEY);
        await entry(page, name).getByLabel('How echo may run').selectOption('Runs freely');
        await page.getByLabel(`When ${name} is active`).selectOption('On demand');
        await expect(page.locator('.tools_totals')).toHaveText(/^Every message carries 2 tools, .* The model can look up 6 more\.$/);
        await expect(page.locator('.tools_name')).not.toContainText(['Find tools']);
        await page.locator('#tools-settings-button .drawer-toggle').click();

        await send(page, 'Say ahoy.');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('It said ahoy.');
        await send(page, 'Thanks.');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Anything else?');
        expect(getPrompt(requests[2])).toContain('result call_2: Ahoy');
        expect(requests.map(offeredTools)).toEqual([
            [WEATHER_TOOL, 'find_tools'],
            ...Array(3).fill([WEATHER_TOOL, 'find_tools', 'echo']),
        ].map(names => expect.arrayContaining(names)));
        expect(requests.map(request => offeredTools(request).length)).toEqual([2, 3, 3, 3]);
    });

    test('shows which extension a tool is from', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await page.route('**/scripts/extensions/third-party/dice-kit/index.js', route => route.fulfill({
            contentType: 'text/javascript',
            body: `SillyTavern.getContext().registerFunctionTool({
                name: 'roll_dice', displayName: 'Roll dice', description: 'Rolls dice and tells the numbers.',
                parameters: { type: 'object', properties: {} }, action: () => '4',
            });`,
        }));
        await page.evaluate(async () => {
            // @ts-ignore Only exists in this test
            await import('./scripts/extensions/third-party/dice-kit/index.js');
        });
        await openDrawer(page);
        await expect(entry(page, 'Roll dice').locator('.tool_call_source.isThirdParty')).toHaveText('dice-kit');

        await page.locator('#tools_drawer').getByLabel('Search tools').fill('dice-kit');
        await expect(page.locator('.tools_name')).toHaveText(['Roll dice']);
    });

    test('keeps a click when the list changes during it', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        const toggle = entry(page, WEATHER_TOOL).getByRole('button').first();
        await toggle.hover();
        await page.mouse.down();
        await page.evaluate(async () => (await import('./scripts/tool-access.js')).toolEvents.dispatchEvent(new Event('change')));
        await page.mouse.up();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    });

    test('finds entries by the names of their tools', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await addConnection(page, KEY);
        await expect(entry(page, name)).toContainText('6 tools');

        await page.locator('#tools_drawer').getByLabel('Search tools').fill('files.read');
        await expect(page.locator('.tools_entry')).toHaveCount(1);
        await page.locator('#tools_drawer').getByLabel('Search tools').fill('nothing like this');
        await expect(page.locator('#tools_drawer')).toContainText('Nothing matches "nothing like this".');
    });

    test('shows the connections of extensions, which cannot be removed', async ({ page }) => {
        await page.route('**/api/mcp/list', async route => {
            const response = await route.fetch();
            const json = await response.json();
            json.connections.push({ id: 'third-party/Harbour/tides', name: 'Tide tables', type: 'http', url: 'https://tides.example/mcp', auth: { mode: 'key' }, extension: 'third-party/Harbour', hasKey: false, env: [], headers: [] });
            await route.fulfill({ json });
        });
        await page.goto('/');
        await setupToolCallChat(page, true, []);
        await page.locator('#tools-settings-button .drawer-toggle').click();
        const entry = page.locator('.tools_entry').filter({ hasText: 'Tide tables' });
        await expect(entry.locator('.tool_call_source.isThirdParty')).toHaveText('Harbour');
        await expect(entry).toHaveAttribute('data-state', 'off');
        await entry.locator('.tools_toggle').click();
        await expect(entry.getByRole('button', { name: 'Remove' })).toHaveCount(0);

        // Only the login can be changed
        await entry.getByRole('button', { name: 'Edit' }).click();
        const form = page.locator('.tools_form');
        await expect(form.getByLabel('Address')).toHaveJSProperty('readOnly', true);
        await expect(form.getByLabel('Name')).toHaveCount(0);
        await expect(form.locator('[name=key]')).toBeFocused();

        await page.evaluate(async () => {
            const { extension_settings } = await import('./scripts/extensions.js');
            const { toolEvents } = await import('./scripts/tool-access.js');
            extension_settings.disabledExtensions.push('third-party/Harbour');
            toolEvents.dispatchEvent(new Event('change'));
        });
        await expect(entry).toHaveCount(0);
    });
});
