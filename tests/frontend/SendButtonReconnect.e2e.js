import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Send button after a reconnect during a generation', () => {
    test.beforeEach(testSetup.goST);

    test('comes back after a group round in which the API was reconnected', async ({ page }) => {
        const generation = await setupTextCompletionMock(page);
        await setupTwoMemberGroup(page);
        await expect(page.locator('#send_but')).toBeVisible();

        // What a Quick Reply does that runs on "group member draft" and switches the API or a connection profile.
        await page.evaluate(async () => {
            const { eventSource, eventTypes } = SillyTavern.getContext();
            const { setOnlineStatus } = await import('./script.js');
            const { waitUntilCondition } = await import('./scripts/utils.js');
            // The page follows the status a moment later, and shows it on the form
            const isShownAsConnected = () => !document.getElementById('send_form').classList.contains('no-connection');
            let isReconnected = false;
            eventSource.on(eventTypes.GROUP_MEMBER_DRAFTED, async () => {
                if (isReconnected) return;
                isReconnected = true;
                setOnlineStatus('no_connection');
                await waitUntilCondition(() => !isShownAsConnected());
                setOnlineStatus('Valid');
                await waitUntilCondition(isShownAsConnected);
            });
        });

        await page.locator('#send_textarea').fill('Hello');
        await page.locator('#send_but').click();

        // Connected again, but the reply is not done: the stop button is shown instead
        await expect.poll(() => generation.requests).toBe(1);
        await expect(page.locator('#mes_stop')).toBeVisible();
        await expect(page.locator('#send_but')).toBeHidden();

        generation.release();
        await expect.poll(() => generation.requests).toBe(2);
        await expect(page.locator('#mes_stop')).toBeHidden();
        await expect(page.locator('#send_but')).toBeVisible();
    });

    test('stays hidden while there is no connection', async ({ page }) => {
        await setupTextCompletionMock(page);
        await setupTwoMemberGroup(page);
        await expect(page.locator('#send_but')).toBeVisible();

        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('./script.js');
            setOnlineStatus('no_connection');
        });
        await expect(page.locator('#send_but')).toBeHidden();

        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('./script.js');
            setOnlineStatus('Valid');
        });
        await expect(page.locator('#send_but')).toBeVisible();
    });
});

async function waitForAppReady(page) {
    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding')
        || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('Send button test user');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
}

/** The first reply waits for release(), so that the test can look at the page while it is being generated. */
async function setupTextCompletionMock(page) {
    let release;
    const released = new Promise(resolve => { release = resolve; });
    const generation = { requests: 0, release };
    // A status check of its own must not end the connection that the test set up
    await page.route('**/api/backends/text-completions/status', route => route.fulfill({ json: { result: 'Valid' } }));
    await page.route('**/api/backends/text-completions/generate', async route => {
        const count = ++generation.requests;
        await released;
        await route.fulfill({ json: { choices: [{ text: `Group reply ${count}` }] } });
    });

    await waitForAppReady(page);
    await page.evaluate(async () => {
        const { changeMainAPI, setOnlineStatus } = await import('./script.js');
        const { textgenerationwebui_settings } = await import('./scripts/textgen-settings.js');
        changeMainAPI('textgenerationwebui');
        Object.assign(textgenerationwebui_settings, {
            type: 'ooba',
            streaming: false,
            server_urls: { ooba: 'http://127.0.0.1:5000' },
        });
        setOnlineStatus('Valid');
    });
    return generation;
}

async function setupTwoMemberGroup(page) {
    await page.evaluate(async () => {
        const { getRequestHeaders, getCharacters } = SillyTavern.getContext();
        const { openGroupById, group_generation_mode, group_activation_strategy } = await import('./scripts/group-chats.js');
        const stamp = Date.now();

        const createChar = async (name) => {
            const body = new FormData();
            body.append('ch_name', name);
            body.append('first_mes', `${name} greeting`);
            const res = await fetch('/api/characters/create', {
                method: 'POST',
                headers: getRequestHeaders({ omitContentType: true }),
                body,
            });
            return await res.text();
        };

        const members = [await createChar(`Alpha ${stamp}`), await createChar(`Beta ${stamp}`)];
        const chatName = `send-button-test-${stamp}`;
        const groupRes = await fetch('/api/groups/create', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                name: `Send Button Test ${stamp}`,
                members,
                avatar_url: '',
                allow_self_responses: false,
                hideMutedSprites: false,
                activation_strategy: group_activation_strategy.LIST,
                generation_mode: group_generation_mode.SWAP,
                disabled_members: [],
                fav: false,
                chat_id: chatName,
                chats: [chatName],
                auto_mode_delay: 5,
            }),
        });
        const group = await groupRes.json();
        await getCharacters();
        await openGroupById(group.id);
    });
}
