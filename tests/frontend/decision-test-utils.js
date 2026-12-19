import { expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

export const DECISION_URL = 'https://decisions.example/v1/systemone';

/**
 * Runs STscript, like a user would in the chat input.
 * @param {import('@playwright/test').Page} page Page
 * @param {string} script STscript
 * @returns {Promise<string>} Pipe
 */
export const run = (page, script) => page.evaluate(async text => (await SillyTavern.getContext().executeSlashCommandsWithOptions(text)).pipe, script);

/**
 * Keeps the settings of a test from the server, and so from the next test.
 * This is done inside the page, because a request that is sent while the page closes can get past a route.
 * @param {import('@playwright/test').Page} page Page that is not loaded yet
 */
export async function blockSaving(page) {
    await page.addInitScript(() => {
        const { fetch } = window;
        window.fetch = (url, options) => String(url).includes('/api/settings/save') ? Promise.resolve(Response.json({ result: 'ok' })) : fetch(url, options);
    });
}

/**
 * Loads SillyTavern without any saved connection, and with a decision profile as the default one.
 * @param {{page: import('@playwright/test').Page}} params Test fixtures
 */
export async function setupDecisions({ page }) {
    await blockSaving(page);
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding') || SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('User');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    await page.evaluate(() => {
        const context = SillyTavern.getContext();
        context.extensionSettings.connectionManager.profiles.splice(0);
        context.extensionSettings.connectionManager.selectedProfile = null;
        delete context.extensionSettings.decisionModels;
    });
    // Other tests may have left another name behind
    await page.evaluate(async () => (await import('./script.js')).setUserName('User', { toastPersonaNameChange: false }));
    expect(await run(page, `/profile-save kind=decision url=${DECISION_URL} model=jev-test description="Fast decisions" Jev | /decision-profile Jev`)).toBe('Jev');
}

/**
 * Stands in for a System One server. Answers every question with `answer(question, name)`.
 * @param {import('@playwright/test').Page} page Page
 * @param {(question: any, name: string, body: any) => any} answer Answer for one question
 * @returns {Promise<any[]>} Requests as the browser sent them
 */
export async function mockDecisionServer(page, answer) {
    const requests = [];
    await page.route('**/api/provider-request/send', async route => {
        const request = route.request().postDataJSON();
        if (request.method === 'GET') {
            return await route.fulfill({ headers: { 'X-Provider-Status': '200' }, json: { models: [{ name: 'jev-test' }] } });
        }
        requests.push(request);
        const answers = Object.fromEntries(Object.entries(request.body.questions).map(([name, question]) => [name, answer(question, name, request.body)]));
        await route.fulfill({ status: 200, headers: { 'X-Provider-Status': '200', 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'jev-test', answers, usage: { input_tokens: 50, output_tokens: 3 } }) });
    });
    return requests;
}

/**
 * Connects a Chat Completion source that answers with `reply(body, index)`.
 * @param {import('@playwright/test').Page} page Page
 * @param {(body: any, index: number) => string|object} reply Text of each reply, or a whole message
 * @returns {Promise<any[]>} Requests as the browser sent them
 */
export async function mockWriter(page, reply) {
    const requests = [];
    await page.route('**/api/backends/chat-completions/generate', async route => {
        const body = route.request().postDataJSON();
        const answer = reply(body, requests.push(body) - 1);
        const message = typeof answer === 'string' ? { content: answer } : answer;
        if (body.stream) {
            await route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ choices: [{ index: 0, delta: message }] })}\n\ndata: [DONE]\n\n` });
        } else {
            await route.fulfill({ json: { choices: [{ index: 0, message }] } });
        }
    });
    await page.evaluate(async () => {
        const { changeMainAPI, setOnlineStatus } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        $('#main_api').val('openai');
        changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_model: 'writer-test-model', stream_openai: false });
        setOnlineStatus('Valid');
    });
    // The app shows it a moment later, but not while something is generated
    await page.locator('#send_but:not(.displayNone)').waitFor();
    return requests;
}

/**
 * Creates characters on the server.
 * @param {import('@playwright/test').Page} page Page
 * @param {{name: string, description?: string}[]} cards Characters
 * @returns {Promise<string[]>} Avatar files, in the same order
 */
export async function createCharacters(page, cards) {
    return await page.evaluate(async cards => {
        const { getCharacters, getRequestHeaders } = await import('./script.js');
        const avatars = [];
        for (const card of cards) {
            const form = new FormData();
            form.append('ch_name', card.name);
            form.append('description', card.description ?? '');
            form.append('first_mes', card.first_mes ?? '');
            const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
            avatars.push(await response.text());
        }
        await getCharacters();
        return avatars;
    }, cards);
}

/**
 * Deletes characters, and groups if given.
 * @param {import('@playwright/test').Page} page Page
 * @param {string[]} avatars Avatar files
 * @param {string[]} [groupIds] Group ids
 */
export async function deleteTestData(page, avatars, groupIds = []) {
    await page.evaluate(async ({ avatars, groupIds }) => {
        // For tests that let the page save. While it closes, their route does not stop that anymore.
        const { fetch } = window;
        window.fetch = (url, options) => String(url).includes('/api/settings/save') ? new Promise(() => { }) : fetch(url, options);
        const { getRequestHeaders } = await import('./script.js');
        const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        for (const id of groupIds) await post('/api/groups/delete', { id });
        for (const avatar of avatars) await post('/api/characters/delete', { avatar_url: avatar, delete_chats: true });
    }, { avatars, groupIds });
    await page.goto('about:blank');
}
