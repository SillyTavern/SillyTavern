import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { createMcpHttpServer } from '../util/mcp-server.js';
import { getPrompt, send, setupToolCallChat, toolCall, WEATHER_TOOL } from './tool-call-test-utils.js';

const KEY = 'synthetic-mcp-key';

test.describe('Tools of an MCP server', () => {
    let server;
    let url;

    test.beforeEach(async ({ page }) => {
        server = createMcpHttpServer({ key: KEY });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}`;
        await page.goto('/');
    });

    test.afterEach(async ({ page }) => {
        // Only the own connection: tests that run at the same time share the user
        await page.evaluate(async name => {
            const { deleteMcpConnection, getMcpConnections } = await import('./scripts/mcp.js');
            const connection = getMcpConnections().find(x => x.name === name);
            if (connection) await deleteMcpConnection(connection.id);
        }, `Test harbour ${url}`);
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });

    /**
     * Adds a connection to the test server.
     * @param {import('@playwright/test').Page} page Page
     * @param {Record<string, string>} [rules] How tools may run
     * @returns {Promise<string>} Id of the connection
     */
    const connect = (page, rules = {}) => page.evaluate(async ({ url, key, rules, name }) => {
        const { refreshMcpTools, saveMcpConnection } = await import('./scripts/mcp.js');
        const { setToolRule } = await import('./scripts/tool-access.js');
        const { id } = await saveMcpConnection({ name, type: 'http', url, auth: { mode: 'key' }, key });
        Object.entries(rules).forEach(([tool, rule]) => setToolRule(id, tool, rule));
        await refreshMcpTools(id);
        return id;
    }, { url, key: KEY, rules, name: `Test harbour ${url}` });

    const offeredTools = request => (request.tools ?? []).map(tool => tool.function.name);
    const question = page => page.locator('.last_mes .tool_ask');

    test('are offered to the model and run after the user allowed it', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'echo', { text: 'Ahoy' })] },
            { content: 'It said ahoy.' },
        ]);
        await connect(page, { slow: 'blocked' });

        await send(page, 'Say ahoy.');
        await expect(question(page)).toContainText('Ahoy');
        expect(server.mcp.seen).not.toContain('tools/call echo');
        await question(page).getByText('Run once').click();

        await expect(page.locator('.last_mes .mes_text').last()).toContainText('It said ahoy.');
        expect(offeredTools(requests[0])).toEqual([WEATHER_TOOL, 'echo', 'fail', 'environment', 'files_read', 'map']);
        expect(getPrompt(requests[1])).toContain('result call_1: Ahoy');
        expect(JSON.stringify(requests)).not.toContain(KEY);
    });

    test('do not run when the user does not allow it', async ({ page }) => {
        const requests = await setupToolCallChat(page, false, [
            { content: '', tool_calls: [toolCall('call_1', 'echo', { text: 'Ahoy' })] },
            { content: 'Fine, then not.' },
        ]);
        await connect(page);

        await send(page, 'Say ahoy.');
        await question(page).getByText('Don\'t run').click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Fine, then not.');
        expect(server.mcp.seen).not.toContain('tools/call echo');
        expect(getPrompt(requests[1]).at(-1)).toMatch(/^result call_1: The user did not allow/);
    });

    test('ask only once when they are always allowed', async ({ page }) => {
        await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'files_read')] },
            { tool_calls: [toolCall('call_2', 'files_read')] },
            { content: 'Read it twice.' },
        ]);
        await connect(page);

        await send(page, 'Read the file twice.');
        await question(page).getByText('Always allow').click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Read it twice.');
        expect(server.mcp.seen.filter(x => x === 'tools/call files.read')).toHaveLength(2);
    });

    test('ask again after the connection leads to another server', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        const id = await connect(page, { 'files.read': 'free', echo: 'blocked' });
        const getRules = () => page.evaluate(async id => {
            const { getToolAccess } = await import('./scripts/tool-access.js');
            return ['files.read', 'echo'].map(tool => getToolAccess('', { id, name: '', tool, target: '' }).rule);
        }, id);
        const save = changes => page.evaluate(async ([id, changes]) => {
            const { getMcpConnections, saveMcpConnection } = await import('./scripts/mcp.js');
            const { name, type, url, auth } = getMcpConnections().find(x => x.id === id);
            await saveMcpConnection({ id, name, type, url, auth, ...changes });
        }, [id, changes]);
        await save({ auth: { mode: 'auto' } });
        expect(await getRules()).toEqual(['free', 'blocked']);
        await save({ url: `${url}/other` });
        expect(await getRules()).toEqual(['ask', 'blocked']);
    });

    test('do not run when the connection changes while the user is asked', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [{ tool_calls: [toolCall('call_1', 'files_read')] }, { content: 'It did not work.' }]);
        const id = await connect(page);
        await send(page, 'Read the file.');
        await expect(question(page)).toBeVisible();
        await page.evaluate(async ([id, url]) => {
            const { getMcpConnections, saveMcpConnection } = await import('./scripts/mcp.js');
            const { name, type, auth } = getMcpConnections().find(x => x.id === id);
            await saveMcpConnection({ id, name, type, url, auth });
        }, [id, `${url}/other`]);
        await question(page).getByText('Run once').click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('It did not work.');
        expect(getPrompt(requests[1]).at(-1)).toContain('now uses a different server');
        expect(server.mcp.seen).not.toContain('tools/call files.read');
    });

    test('show their images in the chat and to the model', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'map')] },
            { content: 'Here is the map.' },
        ]);
        await connect(page, { map: 'free' });
        await page.evaluate(async () => (await import('./scripts/openai.js')).oai_settings.media_inlining = true);

        await send(page, 'Show me the map.');
        const image = page.locator('.last_mes .tool_call_block img');
        await expect(image).toHaveAttribute('src', /^\/?user\/images\/mcp\/.+\.png$/);
        await expect.poll(() => image.evaluate(x => /** @type {HTMLImageElement} */(x).naturalWidth)).toBe(1);
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Here is the map.');
        expect(getPrompt(requests[1]).at(-2)).toContain('The harbour is north.');
        expect(requests[1].messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text' }, { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } }] });
    });

    test('can return sounds, and files that are no text', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'files_read', { report: true })] },
            { content: 'Here is the report.' },
        ]);
        await connect(page, { 'files.read': 'free' });
        await send(page, 'Report, please.');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Here is the report.');

        const sound = page.locator('.last_mes .tool_call_block audio');
        await expect(sound).toHaveAttribute('src', /^\/?user\/images\/mcp\/.+\.wav$/);
        await expect.poll(() => sound.evaluate(x => /** @type {HTMLAudioElement} */(x).duration)).toBeCloseTo(0.1);
        const download = page.waitForEvent('download');
        await page.locator('.last_mes .tool_call_file').click();
        expect((await download).suggestedFilename()).toBe('tide report.pdf');
        expect(fs.readFileSync(await (await download).path(), 'utf8')).toBe('%PDF');
        expect(getPrompt(requests[1]).at(-1)).toContain('[A sound, shown to the user.]\n\n[The file "tide report.pdf" (application/pdf), which the user can download.');
    });

    test('can link to files that the model reads in parts after the user allowed it', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'files_read', { links: true })] },
            { tool_calls: [toolCall('call_2', 'read_linked_file', { uri: 'harbour://logs/year' })] },
            { tool_calls: [toolCall('call_3', 'read_linked_file', { uri: 'harbour://logs/year', start: 20000 })] },
            { tool_calls: [toolCall('call_4', 'read_linked_file', { uri: 'harbour://secrets' })] },
            { content: 'There was a storm.' },
        ]);
        await connect(page, { 'files.read': 'free' });
        await page.evaluate(async () => (await import('./scripts/openai.js')).oai_settings.openai_max_context = 100000);
        await send(page, 'How was the year?');
        await expect(question(page)).toContainText('harbour://logs/year');
        expect(server.mcp.seen).not.toContain('resources/read');
        await question(page).getByText('Run once').click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('There was a storm.');

        expect(offeredTools(requests[0])).not.toContain('read_linked_file');
        expect(offeredTools(requests[1])).toContain('read_linked_file');
        expect(getPrompt(requests[1]).at(-1)).toContain('[Linked file] year (text/plain): harbour://logs/year');
        expect(getPrompt(requests[2]).at(-1)).toContain('Read on with start: 20000.');
        expect(getPrompt(requests[3]).at(-1)).toContain('Storm in December.');
        expect(getPrompt(requests[4]).at(-1)).toContain('No tool result links to "harbour://secrets"');
        expect(server.mcp.seen.filter(x => x === 'resources/read')).toHaveLength(1);
    });

    test('can link to the same address as another server, which is another file', async ({ page }) => {
        const read = (id, more = {}) => ({ tool_calls: [toolCall(id, 'read_linked_file', { uri: 'harbour://logs/year', ...more })] });
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'files_read', { links: true })] }, { content: 'Links.' },
            read('call_2'), read('call_3', { tool: 'files_read' }), { content: 'Read it.' },
        ]);
        await connect(page, { 'files.read': 'free', '(linked files)': 'free' });
        await page.evaluate(async () => (await import('./scripts/openai.js')).oai_settings.openai_max_context = 100000);
        await send(page, 'How was the year?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Links.');
        const other = await page.evaluate(async url => {
            const { saveMcpConnection } = await import('./scripts/mcp.js');
            const { id, target } = await saveMcpConnection({ name: 'Other harbour', type: 'http', url, auth: { mode: 'auto' } });
            const { chat } = await import('./script.js');
            chat[0].extra = { ...chat[0].extra, tool_invocations: [{ id: 'old', name: 'other_logs', parameters: '{}', result: '', links: [{ connection: id, target, uri: 'harbour://logs/year', name: 'year' }] }] };
            return id;
        }, `${url}/other`);
        await send(page, 'Open the file.');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Read it.');
        expect(getPrompt(requests[3]).at(-1)).toContain('whose file you need: files_read, other_logs');
        expect(getPrompt(requests[4]).at(-1)).toContain('calm');
        expect(server.mcp.seen.filter(x => x === 'resources/read')).toHaveLength(1);
        await page.evaluate(async id => (await import('./scripts/mcp.js')).deleteMcpConnection(id), other);
    });

    test('can link to files that are no text', async ({ page }) => {
        const uris = ['harbour://rules.pdf', 'harbour://chart.png', 'harbour://crew'];
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_0', 'files_read', { links: true })] },
            { tool_calls: uris.map((uri, index) => ({ ...toolCall(`call_${index + 1}`, 'read_linked_file', { uri }), index })) },
            { content: 'Read them all.' },
        ]);
        await connect(page, { 'files.read': 'free', '(linked files)': 'free' });
        await send(page, 'What is in the files?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Read them all.');
        const prompt = getPrompt(requests[2]).join('\n');
        expect(prompt).toContain('The harbour closes at nine.');
        expect(prompt).toContain('[An image, shown to the user.]');
        expect(prompt).toContain('Ada, captain');
        await expect(page.locator('.last_mes .tool_call_block img')).toHaveCount(1);
        await expect(page.locator('.last_mes .tool_call_file')).toHaveCount(2);
    });

    test('have a permission for linked files that can turn them off', async ({ page }) => {
        server.mcp.hasFiles = true;
        const requests = await setupToolCallChat(page, true, [{ tool_calls: [toolCall('call_1', 'files_read', { links: true })] }, { content: 'Only links.' }]);
        await connect(page, { 'files.read': 'free' });
        await page.locator('#tools-settings-button .drawer-toggle').click();
        const entry = page.locator('.tools_entry').filter({ hasText: `Test harbour ${url}` });
        await entry.locator('.tools_toggle').click();
        await entry.getByLabel('Permission for linked files').selectOption('Off');
        await page.locator('#tools-settings-button .drawer-toggle').click();
        await send(page, 'What is in the files?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Only links.');
        expect(offeredTools(requests[1])).not.toContain('read_linked_file');
    });

    test('give the model their structured results, but not twice', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'files_read'), { ...toolCall('call_2', 'files_read', { repeated: true }), index: 1 }] },
            { content: 'Two lines.' },
        ]);
        await connect(page, { 'files.read': 'free' });
        await send(page, 'What is in the file?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Two lines.');
        const results = requests[1].messages.filter(message => message.role === 'tool').map(message => message.content);
        expect(results[0]).toBe('file\n\n{"name":"tides.txt","lines":2}');
        expect(JSON.parse(results[1])).toEqual({ name: 'tides.txt', lines: 2 });
    });

    test('are cancelled when the user stops the reply', async ({ page }) => {
        const requests = await setupToolCallChat(page, true, [{ tool_calls: [toolCall('call_1', 'slow')] }, { content: 'Went on anyway.' }]);
        await connect(page, { slow: 'free' });

        await send(page, 'Take your time.');
        await expect.poll(() => server.mcp.seen).toContain('tools/call slow');
        await page.locator('#mes_stop').click();
        await expect.poll(() => server.mcp.cancelled.length).toBe(1);
        expect(requests).toHaveLength(1);
    });

    test('close their question when the user stops the reply', async ({ page }) => {
        await setupToolCallChat(page, true, [{ tool_calls: [toolCall('call_1', 'echo')] }, { content: 'Went on anyway.' }]);
        await connect(page);

        await send(page, 'Say something.');
        await expect(question(page)).toBeVisible();
        await page.evaluate(() => SillyTavern.getContext().stopGeneration());
        await expect(question(page)).toBeHidden();
        expect(server.mcp.seen).not.toContain('tools/call echo');
    });

    test('are only there while the connection is on, also after a reload', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await connect(page);
        const getTools = () => page.evaluate(async () => (await import('./scripts/tool-calling.js')).ToolManager.tools.map(x => x.toFunctionOpenAI().function.name));
        const setState = state => page.evaluate(({ state, name }) => SillyTavern.getContext().executeSlashCommandsWithOptions(`/tools-state state=${state} ${name}`).then(x => x.pipe), { state, name: `Test harbour ${url}` });

        expect(await getTools()).toContain('echo');
        // What took over a name in the meantime belongs to somebody else
        await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({ name: 'fail', description: 'Other.', parameters: { type: 'object', properties: {} }, action: () => 'ok' }));
        expect(await setState('off')).toBe('off');
        expect(await getTools()).not.toContain('echo');
        expect(await getTools()).toContain('fail');
        expect(await setState('always')).toBe('always');
        expect(await getTools()).toContain('echo');

        // Keeps the settings in this test, because other tests save theirs to the same file
        let settings = '';
        await page.route('**/api/settings/save', async route => {
            const body = route.request().postDataBuffer();
            settings = (route.request().headers()['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString();
            await route.fulfill({ json: { result: 'ok' } });
        });
        await page.route('**/api/settings/get', async route => {
            const response = await route.fetch();
            await route.fulfill({ response, json: { ...await response.json(), settings } });
        });
        await page.evaluate(async () => (await import('./script.js')).saveSettings());
        await page.reload();
        await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
        await expect.poll(getTools).toContain('echo');
    });
});
