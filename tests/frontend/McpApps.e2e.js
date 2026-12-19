import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { createMcpHttpServer } from '../util/mcp-server.js';
import { getPrompt, send, setupToolCallChat, toolCall, WEATHER_TOOL } from './tool-call-test-utils.js';

/** A page that talks to SillyTavern like an MCP App, and tries what it must not do. */
const PAGE = `<!DOCTYPE html>
<html><body>
<p id="state">Waiting</p>
<button id="move">Move</button> <button id="weather">Weather</button> <button id="say">Say</button> <button id="tell">Tell</button> <button id="full">Full</button> <button id="link">Link</button> <button id="leave">Leave</button>
<p id="answer"></p>
<p id="attack"></p>
<script>
const waiting = new Map();
let lastId = 0;
const post = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const ask = (method, params = {}) => new Promise((resolve, reject) => { waiting.set(++lastId, { resolve, reject }); post({ id: lastId, method, params }); });
const show = (id, value) => document.getElementById(id).textContent = typeof value === 'string' ? value : JSON.stringify(value);
let input;
addEventListener('message', ({ data }) => {
    if (data.method === 'ui/notifications/tool-input') input = data.params.arguments;
    if (data.method === 'ui/notifications/tool-result') show('state', 'Game ' + input.game + ', ' + data.params.structuredContent.turn + ' moves, ' + data.params._meta.secret);
    if (data.method === 'ui/resource-teardown') post({ id: data.id, result: {} });
    if (!data.method) { const { resolve, reject } = waiting.get(data.id); data.error ? reject(new Error(data.error.message)) : resolve(data.result); }
});
const onClick = (id, action) => document.getElementById(id).onclick = () => action().then(result => show('answer', result), error => show('answer', 'Error: ' + error.message));
onClick('move', () => ask('tools/call', { name: 'move', arguments: { to: 'e4' } }));
onClick('weather', () => ask('tools/call', { name: 'environment', arguments: {} }));
onClick('say', () => ask('ui/message', { role: 'user', content: { type: 'text', text: '/echo I move to e4.' } }));
onClick('tell', () => ask('ui/update-model-context', { content: [{ type: 'text', text: 'The white pawn is on e4.' }] }));
onClick('full', () => ask('ui/request-display-mode', { mode: 'fullscreen' }));
onClick('link', () => ask('ui/open-link', { url: 'javascript:alert(1)' }));
onClick('leave', async () => { location.href = 'https://example.com/'; return 'left'; });
const attempt = async action => { try { return 'REACHED ' + await action(); } catch (error) { return 'blocked'; } };
(async () => {
    const context = await ask('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'Board', version: '1' }, appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] } });
    window.hostContext = context.hostContext;
    post({ method: 'ui/notifications/initialized' });
    post({ method: 'ui/notifications/size-changed', params: { width: 300, height: 240 } });
    show('attack', [
        await attempt(() => top.document.title),
        await attempt(() => parent.document.title),
        await attempt(() => document.cookie),
        await attempt(() => localStorage.length),
        await attempt(() => fetch('ORIGIN/csrf-token').then(x => x.text())),
        await attempt(() => new Promise((resolve, reject) => { const image = new Image(); image.onload = resolve; image.onerror = reject; image.src = 'ORIGIN/img/ai4.png'; })),
        await attempt(() => { top.location = 'https://example.com/'; return 'top'; }),
    ].join(', '));
})();
</script>
</body></html>`;

test.describe('Pages of an MCP server', () => {
    /** The page starts in a frame of its own, which takes a while on a busy computer */
    const START = { timeout: 40000 };
    let server;
    let url;
    let name;

    test.beforeEach(async ({ page, baseURL }) => {
        server = createMcpHttpServer();
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}`;
        name = `Chess ${url}`;
        server.mcp.app = { html: PAGE.replaceAll('ORIGIN', new URL(baseURL).origin), meta: { csp: { connectDomains: [new URL(baseURL).origin] } } };
        await page.goto('/');
    });

    test.afterEach(async ({ page }) => {
        // Only the own connection: tests that run at the same time share the user
        await page.evaluate(async name => {
            const { deleteMcpConnection, getMcpConnections } = await import('./scripts/mcp.js');
            const connection = getMcpConnections().find(x => x.name === name);
            if (connection) await deleteMcpConnection(connection.id);
        }, name);
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });

    /**
     * Starts a chat in which the model opens the page.
     * @param {import('@playwright/test').Page} page Page
     * @param {object[]} replies What the model writes after it opened the page
     * @param {Record<string, string>} rules How the tools may run
     * @returns {Promise<{requests: object[], app: import('@playwright/test').Locator, inside: import('@playwright/test').FrameLocator}>} Requests to the model, the block in the chat, and the page inside of it
     */
    async function openBoard(page, replies = [{ content: 'Your move.' }], rules = { board: 'free' }) {
        const requests = await setupToolCallChat(page, true, [{ content: 'Let us play.', tool_calls: [toolCall('call_1', 'board', { game: 'one' })] }, ...replies]);
        await page.evaluate(async ({ url, rules, name }) => {
            const { refreshMcpTools, saveMcpConnection } = await import('./scripts/mcp.js');
            const { setToolRule } = await import('./scripts/tool-access.js');
            const { id } = await saveMcpConnection({ name, type: 'http', url, auth: { mode: 'auto' } });
            Object.entries(rules).forEach(([tool, rule]) => setToolRule(id, tool, rule));
            await refreshMcpTools(id);
        }, { url, rules, name });
        await send(page, 'A game of chess?');
        const app = page.locator('#chat tool-call-app');
        return { requests, app, inside: app.frameLocator('iframe').frameLocator('iframe') };
    }

    test('show the result of their tool, and cannot reach SillyTavern', async ({ page }) => {
        const { requests, app, inside } = await openBoard(page);
        await expect(inside.locator('#state')).toHaveText('Game one, white moves, only for the page', START);
        await expect(inside.locator('#attack')).toHaveText(Array(7).fill('blocked').join(', '));
        expect(page.url()).not.toContain('example.com');
        await expect(app.locator('iframe')).toHaveCSS('height', '240px');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Your move.');

        // The model gets the text of the result, and not the tool that is only for the page
        expect(requests[0].tools.map(tool => tool.function.name)).toContain('board');
        expect(requests[0].tools.map(tool => tool.function.name)).not.toContain('move');
        expect(getPrompt(requests[1])).toContain('result call_1: The board is open.');

        // It cannot leave for another address either
        await inside.locator('#leave').click();
        await page.waitForTimeout(1000);
        expect(page.frames().map(frame => frame.url()).join()).not.toContain('example.com');
    });

    test('load from other websites only after the user allowed it once', async ({ page }) => {
        const loaded = [];
        const website = createServer((request, response) => {
            loaded.push(request.url);
            response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
        });
        await new Promise(resolve => website.listen(0, '127.0.0.1', resolve));
        const host = `localhost:${website.address().port}`;
        server.mcp.app = { html: PAGE.replace('<p id="attack">', `<img id="logo" src="http://${host}/logo.svg">$&`), meta: { csp: { resourceDomains: [`http://${host}`] } } };
        const { app, inside } = await openBoard(page);
        const reopen = async () => {
            await app.getByRole('button', { name: 'Close the page' }).click();
            await app.getByText('Open', { exact: true }).click();
        };
        const isLogoLoaded = () => inside.locator('#logo').evaluate(image => image.complete && image.naturalWidth > 0);

        await expect(app).toHaveAttribute('data-state', 'asking');
        await expect(app.locator('.tool_app_websites')).toHaveText(host);
        // The model does not wait for the answer
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Your move.');
        await expect(app.locator('iframe')).toHaveCount(0);
        await app.getByText('Open without them').click();
        await expect(inside.locator('#state')).toContainText('Game one');
        await reopen();
        await expect(inside.locator('#state')).toContainText('Game one');
        expect(await isLogoLoaded()).toBe(false);
        expect(loaded).toEqual([]);

        // It can be changed in the Tools menu
        await page.locator('#tools-settings-button .drawer-toggle').click();
        await page.locator('.tools_toggle').filter({ hasText: name }).click();
        const setting = page.getByLabel(`Whether the pages of ${name} may load from other websites`);
        await expect(setting).toHaveValue('ask');
        const answers = page.locator('.tools_tool').filter({ hasText: 'Your answers for these websites' });
        await expect(answers).toContainText(`Not allowed: ${host}`);
        await answers.getByRole('button', { name: 'Ask again' }).click();
        await expect(answers).toHaveCount(0);
        await page.locator('#tools-settings-button .drawer-toggle').click();
        await reopen();
        await app.getByText('Allow', { exact: true }).click();
        await expect.poll(isLogoLoaded).toBe(true);
        await reopen();
        await expect.poll(isLogoLoaded).toBe(true);

        // Another website is a question of its own
        server.mcp.app.meta.csp.connectDomains = ['https://api.example.com'];
        await reopen();
        await expect(app.locator('.tool_app_websites')).toHaveText('api.example.com');
        await app.getByText('Open without them').click();
        await expect.poll(isLogoLoaded).toBe(true);
        expect(await app.locator('iframe').getAttribute('src')).not.toContain('api.example.com');
        website.closeAllConnections();
        await new Promise(resolve => website.close(resolve));
    });

    test('keep running while the model goes on with other tools', async ({ page }) => {
        const { inside } = await openBoard(page, [{ content: 'First the weather.', tool_calls: [toolCall('call_2', WEATHER_TOOL)] }, { content: 'Your move.' }], { board: 'free' });
        await page.evaluate(async tool => (await import('./scripts/tool-access.js')).setToolRule(`tool:${tool}`, tool, 'ask'), WEATHER_TOOL);
        await inside.locator('#state').evaluate(element => element.dataset.mark = 'first');
        await page.locator('.last_mes .tool_ask').getByText('Run once').click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Your move.');
        await expect(inside.locator('#state')).toHaveAttribute('data-mark', 'first');
        await page.evaluate(async tool => (await import('./scripts/tool-access.js')).forgetToolAccess(`tool:${tool}`), WEATHER_TOOL);
    });

    test('can use the tools of their server if the user allows it', async ({ page }) => {
        const { inside } = await openBoard(page);
        const question = page.locator('.tool_ask');
        await inside.locator('#move').click();
        await expect(question).toContainText('e4');
        expect(server.mcp.seen).not.toContain('tools/call move');
        await question.getByText('Always allow').click();
        await expect(inside.locator('#answer')).toContainText('Moved to e4.');

        await inside.locator('#weather').click();
        await question.getByText('Don\'t run').click();
        await expect(inside.locator('#answer')).toContainText('did not allow');
        expect(server.mcp.seen).not.toContain('tools/call environment');
        // It cannot ask over and over again
        await inside.locator('#move').click();
        await expect(inside.locator('#answer')).toContainText('Moved to e4.');
        await inside.locator('#weather').click();
        await expect(inside.locator('#answer')).toContainText('did not allow');
        await expect(question).toHaveCount(0);
    });

    test('can tell the model something, and send a message if the user allows it', async ({ page }) => {
        const { requests, inside } = await openBoard(page, [{ content: 'Your move.' }, { content: 'A classic opening.' }]);
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Your move.');
        await inside.locator('#tell').click();
        await expect(inside.locator('#answer')).toHaveText('{}');
        // Like a user. In Firefox, fill() does nothing while the page in the message has the focus.
        await page.locator('#send_textarea').click();
        await page.keyboard.type('My draft');

        await inside.locator('#say').click();
        await expect(page.locator('.tool_ask')).toContainText('I move to e4.');
        await page.locator('.tool_ask').getByText('Send', { exact: true }).click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('A classic opening.');
        // It is a message, not a command. What the user was writing stays.
        const prompt = getPrompt(requests.at(-1));
        expect(prompt.at(-1)).toBe('user: /echo I move to e4.');
        expect(prompt.find(message => message.startsWith('result call_1'))).toContain('The white pawn is on e4.');
        await expect(page.locator('#send_textarea')).toHaveValue('My draft');
    });

    test('can fill the screen, and only open web pages', async ({ page }) => {
        const { app, inside } = await openBoard(page);
        await inside.locator('#full').click();
        await expect(inside.locator('#answer')).toHaveText('{"mode":"fullscreen"}');
        const { width, height } = page.viewportSize();
        expect(await app.boundingBox()).toEqual({ x: 0, y: 0, width, height });
        await app.getByRole('button', { name: 'Leave full screen' }).click();
        await expect(app.locator('iframe')).toHaveCSS('height', '240px');
        await expect(inside.locator('#state')).toContainText('Game one');

        await inside.locator('#link').click();
        await expect(inside.locator('#answer')).toContainText('Only web pages can be opened.');
        await expect(page.locator('.tool_ask')).toHaveCount(0);
    });

    test('close when their connection leads to another server', async ({ page }) => {
        const { app, inside } = await openBoard(page, undefined, { board: 'free', move: 'free' });
        await expect(inside.locator('#state')).toContainText('Game one');
        // The message is drawn again at the end of the reply, which opens the page once more
        await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
        const save = changes => page.evaluate(async ([name, changes]) => {
            const { getMcpConnections, saveMcpConnection } = await import('./scripts/mcp.js');
            const { id, type, url, auth } = getMcpConnections().find(x => x.name === name);
            await saveMcpConnection({ id, name, type, url, auth, ...changes });
        }, [name, changes]);
        await save({ url: `${url}/other` });
        await expect(app.locator('iframe')).toHaveCount(0);
        await expect(app).toContainText('was changed or removed');
        server.mcp.seen.length = 0;
        await app.getByText('Try again').click();
        await expect(app).toContainText('leads to another server now');
        expect(server.mcp.seen).not.toContain('resources/read');

        // The page is there again with the server that it is from
        await save({ url });
        await app.getByText('Try again').click();
        await expect(inside.locator('#state')).toContainText('Game one');
    });

    test('stay closed in an old chat until the user opens them', async ({ page }) => {
        const { app, inside } = await openBoard(page);
        await expect(inside.locator('#state')).toContainText('Game one');
        await app.getByRole('button', { name: 'Close the page' }).click();
        await expect(app).toHaveAttribute('data-state', 'closed');
        await expect(app.locator('iframe')).toHaveCount(0);

        await page.evaluate(async () => {
            const { chat, updateMessageBlock } = await import('./script.js');
            chat.splice(0, chat.length, ...JSON.parse(JSON.stringify(chat)));
            updateMessageBlock(chat.length - 1, chat.at(-1));
        });
        await expect(app).toHaveAttribute('data-state', 'closed');
        await app.getByText('Open', { exact: true }).click();
        await expect(inside.locator('#state')).toHaveText('Game one, white moves, only for the page', START);
        // Shown again from the chat, the tool did not run a second time
        expect(server.mcp.seen.filter(x => x === 'tools/call board')).toHaveLength(1);
    });
});
