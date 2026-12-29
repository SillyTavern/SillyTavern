import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/** @type {{ name: string, avatar: string, greeting: string }} */
let first;
/** @type {{ name: string, avatar: string, greeting: string }} */
let second;

test.beforeEach(async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    first = await createCharacter(page, 'First');
    second = await createCharacter(page, 'Second');
});

test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.evaluate(async () => (await import('./script.js')).closeCurrentChat());
    for (const { avatar } of [first, second]) {
        await post(page, '/api/characters/delete', { avatar_url: avatar, delete_chats: true });
    }
});

test.describe('Opening a chat', () => {
    test('closes a message editor that is still open, and the next one opens', async ({ page }) => {
        await select(page, first);
        await say(page, 'Hello');
        await page.locator('.last_mes .mes_edit').click();
        await expect(page.locator('#curEditTextarea')).toHaveValue('Hello');
        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/newchat'));

        await expect(getMessages(page)).toHaveText([first.greeting]);
        await page.locator('.last_mes .mes_edit').click();
        await expect(page.locator('#curEditTextarea')).toHaveValue(first.greeting);
    });

    test('does not rewrite a chat opened while clearing the previous one for deletion', async ({ page }) => {
        await select(page, second);
        const file_name = await getChatName(page, second);
        const read = () => post(page, '/api/chats/get', { avatar_url: second.avatar, file_name });
        const before = await read();
        await select(page, first);

        await page.evaluate(async avatar => {
            const { characters, eventSource, eventTypes, selectCharacterById } = SillyTavern.getContext();
            async function switchChat() {
                eventSource.removeListener(eventTypes.ITEMIZED_PROMPTS_SAVED, switchChat);
                await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
            }
            eventSource.on(eventTypes.ITEMIZED_PROMPTS_SAVED, switchChat);
            await (await import('./script.js')).doNewChat({ deleteCurrentChat: true });
        }, second.avatar);

        await expect(getMessages(page)).toHaveText([second.greeting]);
        expect(await read()).toBe(before);
        expect(await getSavedMessages(page, first)).toEqual([first.greeting]);
    });

    test('works while the characters are refreshed and get another index', async ({ page }) => {
        const answer = await hold(page, '**/api/chats/get');
        const index = await page.evaluate(avatar => SillyTavern.getContext().characters.findIndex(x => x.avatar === avatar), second.avatar);
        const opened = select(page, second);
        await answer.asked;
        const added = await createCharacter(page, '0 added');
        expect(await page.evaluate(() => Number(SillyTavern.getContext().characterId)), 'the character has another index').not.toBe(index);
        answer.resolve();
        await opened;

        await expect(getMessages(page)).toHaveText([second.greeting]);
        await say(page, 'Hello');
        expect(await getSavedMessages(page, second)).toEqual([second.greeting, 'Hello']);
        await post(page, '/api/characters/delete', { avatar_url: added.avatar, delete_chats: true });
    });

    test('finds the characters while they are being refreshed', async ({ page }) => {
        const [before, meanwhile] = await page.evaluate(async () => {
            const { characters, getCharacters } = SillyTavern.getContext();
            const lengths = [characters.length];
            const { json } = Response.prototype;
            Response.prototype.json = async function () {
                const data = await json.call(this);
                if (this.url.endsWith('/api/characters/all')) {
                    lengths.push(characters.length);
                }
                return data;
            };
            await getCharacters();
            return lengths;
        });
        expect(meanwhile).toBe(before);
    });

    for (const command of ['/go', '/random']) {
        test(`works with ${command} while another chat is being reloaded`, async ({ page }) => {
            await select(page, first);
            const answer = await hold(page, '**/api/chats/get');
            const reloaded = page.evaluate(() => SillyTavern.getContext().reloadCurrentChat());
            await answer.asked;
            const opened = page.evaluate(async ({ command, name }) => {
                const { characters, executeSlashCommandsWithOptions } = SillyTavern.getContext();
                // Makes /random choose this character
                Math.random = () => (characters.findIndex(x => x.name === name) + 0.5) / characters.length;
                await executeSlashCommandsWithOptions(command === '/go' ? `/go ${name}` : command);
            }, { command, name: second.name });
            await expect.poll(() => page.evaluate(() => SillyTavern.getContext().characters[SillyTavern.getContext().characterId]?.avatar)).toBe(second.avatar);
            answer.resolve();
            await Promise.all([reloaded, opened]);

            await expect(getMessages(page)).toHaveText([second.greeting]);
            await say(page, 'Hello');
            expect(await getSavedMessages(page, second)).toEqual([second.greeting, 'Hello']);
            expect(await getSavedMessages(page, first)).toEqual([first.greeting]);
        });
    }

    test('works when a chat is renamed while it is being reloaded', async ({ page }) => {
        await select(page, first);
        await say(page, 'Hello');
        await renameDuringReload(page, '**/api/chats/get');
        await expect(getMessages(page)).toHaveText([first.greeting, 'Hello']);
    });

    test('works when a group chat is renamed while it is being reloaded', async ({ page }) => {
        const group = await openGroup(page);
        await say(page, 'Hello');
        await renameDuringReload(page, '**/api/chats/group/get');
        await expect(getMessages(page)).toHaveText([first.greeting, second.greeting, 'Hello']);
        await post(page, '/api/groups/delete', { id: group.id });
    });

    test('leaves saving to extensions that clear the open chat', async ({ page }) => {
        await select(page, first);
        await page.evaluate(async () => {
            const { clearChat, saveChat } = SillyTavern.getContext();
            await clearChat({ clearData: true });
            await saveChat();
        });
        expect(await getSavedMessages(page, first)).toEqual([]);
        await say(page, 'Hello');
        expect(await getSavedMessages(page, first)).toEqual(['Hello']);
    });
});

test.describe('A save that has to wait', () => {
    /** Sends a message while the save of the one before is held back. */
    async function sendTwice(page, url, meanwhile) {
        const saves = await hold(page, url);
        const sent = [send(page, 'One')];
        await saves.asked;
        sent.push(send(page, 'Two'));
        await page.waitForFunction(() => SillyTavern.getContext().chat.at(-1).mes === 'Two');
        await meanwhile();
        saves.resolve();
        await Promise.all(sent);
    }

    test('is kept when the characters are refreshed and get another index', async ({ page }) => {
        await select(page, second);
        const added = await post(page, '/api/characters/create', { ch_name: `0 added ${Date.now()}` });
        await sendTwice(page, '**/api/chats/save', () => page.evaluate(() => SillyTavern.getContext().getCharacters()));
        expect(await getSavedMessages(page, second)).toEqual([second.greeting, 'One', 'Two']);
        await post(page, '/api/characters/delete', { avatar_url: added, delete_chats: true });
    });

    test('is kept too when it only starts a second after the change', async ({ page }) => {
        await select(page, second);
        const added = await post(page, '/api/characters/create', { ch_name: `0 added ${Date.now()}` });
        const getIndex = () => page.evaluate(() => Number(SillyTavern.getContext().characterId));
        const index = await getIndex();
        await page.clock.install();
        await page.clock.pauseAt(Date.now() + 60000);
        const refreshed = page.evaluate(async () => {
            const { chat, getCharacters } = SillyTavern.getContext();
            chat[0].mes = 'Changed';
            (await import('./script.js')).saveChatDebounced();
            await getCharacters();
        });
        await expect.poll(getIndex).not.toBe(index);
        await page.clock.resume();
        await refreshed;
        await expect.poll(() => getSavedMessages(page, second)).toEqual(['Changed']);
        await post(page, '/api/characters/delete', { avatar_url: added, delete_chats: true });
    });

    test('is kept in a group when the next member replies', async ({ page }) => {
        const group = await openGroup(page);
        // A group generation selects each member that replies
        await sendTwice(page, '**/api/chats/group/save', () => page.evaluate(async () => (await import('./script.js')).setCharacterId('0')));
        await page.evaluate(async () => (await import('./script.js')).setCharacterId(undefined));
        const saved = JSON.parse(await post(page, '/api/chats/group/get', { id: group.chat_id }));
        expect(saved.slice(-2).map(x => x.mes)).toEqual(['One', 'Two']);
        await post(page, '/api/groups/delete', { id: group.id });
    });

    test('is complete when its overwrite is confirmed after the chat has changed', async ({ page }) => {
        await select(page, first);
        await say(page, 'One');
        // Another tab has saved this chat in the meantime
        await page.evaluate(() => { SillyTavern.getContext().chatMetadata.integrity = 'outdated'; });
        const sent = send(page, 'Two');
        const popup = page.locator('dialog[open]');
        await expect(popup).toContainText('Chat integrity check failed');
        // The save for this message gives up, because the popup is still open
        await say(page, 'Three');
        await popup.locator('.popup-input').fill('OVERWRITE');
        await popup.locator('.popup-button-ok').click();
        await sent;

        expect(await getSavedMessages(page, first)).toEqual([first.greeting, 'One', 'Two', 'Three']);
    });
});

const getMessages = page => page.locator('#chat .mes_text');

async function post(page, route, body) {
    return await page.evaluate(async ({ route, body }) => {
        const response = await fetch(route, { method: 'POST', headers: SillyTavern.getContext().getRequestHeaders(), body: JSON.stringify(body) });
        return await response.text();
    }, { route, body });
}

async function createCharacter(page, prefix) {
    const name = `${prefix} ${Date.now()}`;
    const greeting = `Greeting of ${name}`;
    const avatar = await post(page, '/api/characters/create', { ch_name: name, first_mes: greeting });
    await page.evaluate(() => SillyTavern.getContext().getCharacters());
    return { name, greeting, avatar };
}

async function select(page, { avatar }) {
    await page.evaluate(async avatar => {
        const { characters, selectCharacterById } = SillyTavern.getContext();
        await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
    }, avatar);
}

/** Opens a new group with both characters. */
async function openGroup(page) {
    const chat = `${first.name} group`;
    const group = JSON.parse(await post(page, '/api/groups/create', { name: chat, members: [first.avatar, second.avatar], avatar_url: '', allow_self_responses: false, activation_strategy: 0, generation_mode: 0, disabled_members: [], fav: false, chat_id: chat, chats: [chat] }));
    await page.evaluate(async id => {
        await SillyTavern.getContext().getCharacters();
        await (await import('./scripts/group-chats.js')).openGroupById(id);
    }, group.id);
    await expect(getMessages(page)).toHaveText([first.greeting, second.greeting]);
    return group;
}

async function send(page, text) {
    await page.evaluate(text => SillyTavern.getContext().executeSlashCommandsWithOptions(`/send ${text}`), text);
}

async function say(page, text) {
    await send(page, text);
    await expect(getMessages(page).last()).toHaveText(text);
}

async function renameDuringReload(page, url) {
    const answer = await hold(page, url, { times: 1 });
    const reloaded = page.evaluate(() => SillyTavern.getContext().reloadCurrentChat());
    await answer.asked;
    await page.evaluate(async name => { await SillyTavern.getContext().executeSlashCommandsWithOptions(`/renamechat ${name}`); }, `Renamed ${Date.now()}`);
    answer.resolve();
    await reloaded;
}

async function getChatName(page, { avatar }) {
    return await page.evaluate(avatar => SillyTavern.getContext().characters.find(x => x.avatar === avatar).chat, avatar);
}

/** Reads the chat file of the character that is set in its card. */
async function getSavedMessages(page, character) {
    const file_name = await getChatName(page, character);
    return JSON.parse(await post(page, '/api/chats/get', { avatar_url: character.avatar, file_name })).slice(1).map(x => x.mes);
}

/** Holds back the requests to a route until resolve() is called. */
async function hold(page, url, { times } = {}) {
    const asked = Promise.withResolvers();
    const answer = Promise.withResolvers();
    await page.route(url, async route => {
        asked.resolve();
        await answer.promise;
        await route.continue();
    }, { times });
    return { asked: asked.promise, resolve: answer.resolve };
}
