import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Sending after a swipe that could not finish normally', () => {
    test.beforeEach(testSetup.goST);

    for (const stream of [false, true]) {
        test(`works when a new chat is opened as soon as the reply is there (streaming: ${stream})`, async ({ page }) => {
            const requests = await setupChat(page, stream);
            await openChatWithReply(page);

            // The same moment at which a Quick Reply runs that is set to execute on AI messages.
            await page.evaluate(() => {
                const { eventSource, eventTypes, executeSlashCommandsWithOptions } = SillyTavern.getContext();
                eventSource.once(eventTypes.CHARACTER_MESSAGE_RENDERED, () => { executeSlashCommandsWithOptions('/newchat'); });
            });
            await page.locator('.last_mes .swipe_right').click();
            await expectNewChat(page);

            await send(page, 'Second message');
            await expect(page.locator('#chat .mes_text')).toHaveText(['Greeting', 'Second message', 'Reply 3']);
            expect(requests).toHaveLength(3);
        });
    }

    test('works when a new chat is opened before the swipe asks for a reply, and leaves that chat alone', async ({ page }) => {
        const requests = await setupChat(page);
        await openChatWithReply(page);

        await page.evaluate(() => {
            const { eventSource, eventTypes, executeSlashCommandsWithOptions } = SillyTavern.getContext();
            // Not once(), which does not wait for the listener
            eventSource.on(eventTypes.MESSAGE_SWIPED, () => executeSlashCommandsWithOptions('/newchat'));
        });
        await page.locator('.last_mes .swipe_right').click();
        await expectNewChat(page);
        expect(requests, 'the swipe does not ask for a reply in the new chat').toHaveLength(1);

        await send(page, 'Second message');
        await expect(page.locator('#chat .mes_text')).toHaveText(['Greeting', 'Second message', 'Reply 2']);
    });

    test('works when Horde refuses the swipe', async ({ page }) => {
        await setupChat(page);
        await openChatWithReply(page);

        await page.evaluate(async () => {
            const { changeMainAPI } = await import('./script.js');
            const { kai_settings } = await import('./scripts/kai-settings.js');
            changeMainAPI('koboldhorde');
            kai_settings.preset_settings = 'gui';
        });
        await page.locator('.last_mes .swipe_right').click();
        await expect(page.locator('.toast-error')).toContainText('GUI Settings preset is not supported for Horde');

        await connect(page);
        await expect.poll(() => page.evaluate(() => SillyTavern.getContext().swipe.state()), 'the swipe has ended').toBe('none');
        await send(page, 'Second message');
        await expect(page.locator('#chat .mes_text')).toHaveText(['Greeting', 'First message', 'Reply 1', 'Second message', 'Reply 2']);
    });
});

test.describe('Swiping while the last reply is still being saved', () => {
    test.beforeEach(testSetup.goST);

    test('keeps the new reply when both are streamed', async ({ page }) => {
        const requests = await setupChat(page, true);
        const save = Promise.withResolvers();
        const reply = Promise.withResolvers();
        let isSaving = false;
        await page.route('**/api/chats/save', async route => {
            if (!isSaving && route.request().postData().includes('"mes":"Reply 1"')) {
                isSaving = true;
                await save.promise;
            }
            await route.fallback();
        });
        await openChatWithReply(page);
        await expect.poll(() => isSaving, 'the first reply is being saved').toBe(true);

        await page.route('**/api/backends/chat-completions/generate', async route => {
            await reply.promise;
            await route.fallback();
        });
        const request = page.waitForRequest('**/api/backends/chat-completions/generate');
        await page.locator('.last_mes .swipe_right').click();
        await request;
        const saved = page.waitForResponse('**/api/chats/save');
        save.resolve();
        await saved;
        // The first generation ends right after the save
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
        reply.resolve();

        await expect(page.locator('.last_mes .mes_text')).toHaveText('Reply 2');
        await expect.poll(() => page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipes)).toEqual(['Reply 1', 'Reply 2']);
        expect(requests).toHaveLength(2);
    });
});

/** Connects to an API that answers with "Reply 1", "Reply 2" and so on. */
async function setupChat(page, stream = false) {
    const requests = [];
    await page.route('**/api/backends/chat-completions/generate', async route => {
        const count = requests.push(route.request().postDataJSON());
        const reply = { content: `Reply ${count}` };
        if (stream) {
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
        await welcome.getByRole('textbox').fill('Swipe test user');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    await connect(page, stream);
    return requests;
}

async function connect(page, stream = false) {
    await page.evaluate(async stream => {
        const { changeMainAPI, setOnlineStatus } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_model: 'swipe-test-model', stream_openai: stream });
        setOnlineStatus('Valid');
    }, stream);
}

async function openChatWithReply(page) {
    await page.evaluate(async () => {
        const { getRequestHeaders, getCharacters, selectCharacterById } = SillyTavern.getContext();
        const body = new FormData();
        body.append('ch_name', `Swipe test ${Date.now()}`);
        body.append('first_mes', 'Greeting');
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body });
        const avatar = await response.text();
        await getCharacters();
        await selectCharacterById(SillyTavern.getContext().characters.findIndex(character => character.avatar === avatar));
    });
    await send(page, 'First message');
    await expect(page.locator('#chat .mes_text')).toHaveText(['Greeting', 'First message', 'Reply 1']);
    await page.waitForFunction(() => SillyTavern.getContext().swipe.isAllowed());
}

async function expectNewChat(page) {
    await expect(page.locator('#chat .mes_text')).toHaveText(['Greeting']);
    await expect.poll(() => page.evaluate(() => SillyTavern.getContext().swipe.state()), 'the swipe has ended').toBe('none');
    await expect(page.locator('#chat .mes_text'), 'the swipe did not change the new chat').toHaveText(['Greeting']);
}

async function send(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_textarea').press('Enter');
}
