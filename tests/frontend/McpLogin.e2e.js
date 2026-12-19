import { expect, test } from '@playwright/test';
import { createLoginServer } from '../util/mcp-login-server.js';
import { createMcpHttpServer } from '../util/mcp-server.js';
import { setupToolCallChat } from './tool-call-test-utils.js';

const SECRET = 'synthetic-client-secret';

test.describe('Login to an MCP server', () => {
    let server;
    let loginServer;
    let url;
    let name;

    test.beforeEach(async ({ page }) => {
        loginServer = createLoginServer();
        server = createMcpHttpServer({ login: loginServer.login });
        for (const x of [server, loginServer]) await new Promise(resolve => x.listen(0, '127.0.0.1', resolve));
        server.loginUrl = `http://127.0.0.1:${loginServer.address().port}`;
        url = `http://127.0.0.1:${server.address().port}/`;
        name = `Test <b>harbour</b> ${server.address().port}`;
        await page.goto('/');
        await setupToolCallChat(page, true, []);
        await page.locator('#tools-settings-button .drawer-toggle').click();
        await page.getByRole('button', { name: 'Add connection' }).click();
        await drawer(page).getByLabel('Address').fill(url);
        await drawer(page).getByLabel('Name').fill(name);
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(async name => {
            const { deleteMcpConnection, getMcpConnections } = await import('./scripts/mcp.js');
            const connection = getMcpConnections().find(x => x.name === name);
            if (connection) await deleteMcpConnection(connection.id);
        }, name);
        for (const x of [server, loginServer]) {
            x.closeAllConnections();
            await new Promise(resolve => x.close(resolve));
        }
    });

    const drawer = page => page.locator('#tools_drawer');
    const entry = page => page.locator('.tools_entry').filter({ has: page.locator('.tools_name', { hasText: name }) });
    const connect = page => page.getByRole('button', { name: 'Connect', exact: true }).click();

    test('happens in a new window, which closes again', async ({ page, context }) => {
        await connect(page);
        await expect(entry(page)).toContainText('Sign-in needed');

        const opened = context.waitForEvent('page');
        await entry(page).getByRole('button', { name: 'Sign in' }).click();
        const signInPage = await opened;
        await expect(entry(page)).toContainText('6 tools');
        await expect.poll(() => signInPage.isClosed()).toBe(true);

        await entry(page).getByRole('button', { name: 'Sign out' }).click();
        await expect(entry(page)).toContainText('Sign-in needed');
    });

    test('is offered when only using a tool needs it', async ({ page }) => {
        await connect(page);
        const opened = page.context().waitForEvent('page');
        await entry(page).getByRole('button', { name: 'Sign in' }).click();
        await opened;
        await expect(entry(page)).toContainText('6 tools');

        server.neededScope = 'write';
        const message = await page.evaluate(async name => {
            const { getMcpConnections } = await import('./scripts/mcp.js');
            const { setToolRule } = await import('./scripts/tool-access.js');
            const { ToolManager } = await import('./scripts/tool-calling.js');
            setToolRule(getMcpConnections().find(x => x.name === name).id, 'echo', 'free');
            return String(await ToolManager.invokeFunctionTool('echo', { text: 'Ahoy' }));
        }, name);
        expect(message).toContain('You need to sign in to this server.');
        await expect(entry(page)).toContainText('Sign-in needed');
        await expect(entry(page).getByRole('button', { name: 'Sign in' })).toBeVisible();
    });

    test('is offered right away with an own app, also when the server shows its tools without a login', async ({ page }) => {
        const redirectUrl = new URL('/api/mcp/callback', page.url()).href;
        loginServer.login.canRegister = false;
        loginServer.login.apps.set('own-app', { client_id: 'own-app', client_secret: SECRET, redirect_uris: [redirectUrl] });
        await drawer(page).getByLabel('Address').fill(`${url}open`);
        await drawer(page).getByText('More options').click();
        await drawer(page).getByLabel('Client ID', { exact: true }).fill('own-app');
        await drawer(page).getByLabel('Client secret', { exact: true }).fill(SECRET);
        await connect(page);
        await expect(entry(page)).toContainText('6 tools');

        const opened = page.context().waitForEvent('page');
        await entry(page).getByRole('button', { name: 'Sign in' }).click();
        await opened;
        await expect(entry(page).getByRole('button', { name: 'Sign out' })).toBeVisible();
        await expect(entry(page).getByRole('button', { name: 'Sign in' })).toHaveCount(0);
        expect(loginServer.login.accessTokens.size).toBe(1);
    });

    test('gives a link when the browser blocks the window', async ({ page, context }) => {
        await page.evaluate(() => window.open = () => null);
        await connect(page);
        await entry(page).getByRole('button', { name: 'Sign in' }).click();
        const popup = page.locator('dialog[open]');
        await expect(popup.locator('h3')).toHaveText(`Sign in to "${name}"`);
        const opened = context.waitForEvent('page');
        await popup.getByRole('link', { name: 'Open the sign-in page' }).click();
        await opened;
        await expect(entry(page)).toContainText('6 tools');
    });

    test('takes the address from the user when the browser runs on another device', async ({ page }) => {
        // The origin of the request is what a phone in the same network would send
        await page.route('**/api/mcp/sign-in', async route => route.continue({ headers: { ...route.request().headers(), origin: 'http://192.168.1.5:8000' } }));
        await connect(page);
        await page.evaluate(() => window.open = () => null);
        await entry(page).getByRole('button', { name: 'Sign in' }).click();

        const popup = page.locator('dialog[open]');
        const link = await popup.getByRole('link', { name: 'Open the sign-in page' }).getAttribute('href');
        const address = (await fetch(link, { redirect: 'manual' })).headers.get('location');
        expect(address).toContain('http://localhost:8000/');
        await popup.locator('.popup-input').fill(address);
        await popup.locator('.popup-button-ok').click();
        await expect(entry(page)).toContainText('6 tools');
    });

    test('works by itself with a client ID and secret, which is not shown again', async ({ page }) => {
        loginServer.login.apps.set('robot', { client_id: 'robot', client_secret: SECRET });
        await drawer(page).getByLabel('Login', { exact: true }).selectOption('Client ID and secret');
        await drawer(page).getByLabel('Client ID', { exact: true }).fill('robot');
        await drawer(page).getByLabel('Client secret').fill(SECRET);
        await drawer(page).getByText('More options').click();
        await drawer(page).getByLabel('Headers, one per line').fill('X-Team: harbour-team');
        await connect(page);
        await expect(entry(page)).toContainText('6 tools');
        const toolRequests = server.requests.filter(({ method }) => method === 'POST');
        expect(toolRequests.at(-1).headers).toMatchObject({ 'x-team': 'harbour-team' });

        await entry(page).getByRole('button', { name: 'Edit' }).click();
        await expect(drawer(page).getByLabel('Client ID', { exact: true })).toHaveValue('robot');
        await expect(drawer(page).getByLabel('Client secret')).toHaveValue('');
        await expect(drawer(page).getByLabel('Headers, one per line')).toHaveValue('X-Team:');
    });
});
