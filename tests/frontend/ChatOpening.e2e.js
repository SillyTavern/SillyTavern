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

    test('works while another character is being created', async ({ page }) => {
        await select(page, first);
        const name = `New ${first.name}`;
        const refreshed = await hold(page, '**/api/characters/all');
        await page.locator('#rightNavDrawerIcon').click();
        await page.locator('#rm_button_characters').click();
        await page.locator('#rm_button_create').click();
        await page.locator('#character_name_pole').fill(name);
        await page.locator('#create_button_label').click();
        await refreshed.asked;
        await select(page, second);
        refreshed.resolve();
        await expect(page.locator('#toast-container')).toContainText('Character Created');

        await say(page, 'Hello');
        expect(await getSavedMessages(page, second)).toEqual([second.greeting, 'Hello']);
        const avatar_url = await page.evaluate(name => SillyTavern.getContext().characters.find(x => x.name === name).avatar, name);
        await post(page, '/api/characters/delete', { avatar_url, delete_chats: true });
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

    test('with /go stops a new chat that still waits for a save', async ({ page }) => {
        await select(page, second);
        const chat = await getChatName(page, second);
        await select(page, first);
        const save = await hold(page, '**/api/chats/save');
        const sent = send(page, 'Hello');
        await save.asked;
        const opened = page.evaluate(async name => {
            const started = (await import('./script.js')).doNewChat({ deleteCurrentChat: true });
            await SillyTavern.getContext().executeSlashCommandsWithOptions(`/go ${name}`);
            await started;
        }, second.name);
        await expect(getMessages(page)).toHaveText([second.greeting]);
        save.resolve();
        await Promise.all([sent, opened]);

        expect(await getChatName(page, second)).toBe(chat);
        expect(await getSavedMessages(page, second)).toEqual([second.greeting]);
    });

    test('with /go is not remembered if another character is opened meanwhile', async ({ page }) => {
        await select(page, first);
        const answer = await hold(page, '**/api/chats/get');
        const opened = page.evaluate(name => SillyTavern.getContext().executeSlashCommandsWithOptions(`/go ${name}`).then(() => { }), second.name);
        await answer.asked;
        // A click on a character in the list does both
        await page.evaluate(async avatar => (await import('./script.js')).setActiveCharacter(avatar), first.avatar);
        const selected = select(page, first);
        await expect.poll(() => answer.count, 'the other chat is requested').toBe(2);
        answer.resolve();
        await Promise.all([opened, selected]);

        expect(await page.evaluate(async () => (await import('./script.js')).active_character)).toBe(first.avatar);
    });

    test('by starting a new one deletes the right old one, even if a second one is started', async ({ page }) => {
        const group = await openGroup(page);
        const load = await hold(page, '**/api/chats/group/get');
        const startNewChat = deleteCurrentChat => page.evaluate(async deleteCurrentChat => (await import('./script.js')).doNewChat({ deleteCurrentChat }), deleteCurrentChat);
        const started = [startNewChat(true)];
        await load.asked;
        started.push(startNewChat(false));
        await expect.poll(() => load.count, 'the other new chat is requested').toBe(2);
        load.resolve();
        await Promise.all(started);

        const { chats } = await page.evaluate(id => SillyTavern.getContext().groups.find(x => x.id === id), group.id);
        expect(chats).toHaveLength(2);
        expect(chats).not.toContain(group.chat_id);
        await post(page, '/api/groups/delete', { id: group.id });
    });

    test('of a group while the old chat of a character is deleted causes no error', async ({ page }) => {
        const group = await openGroup(page);
        await select(page, first);
        const chat = await getChatName(page, first);
        await page.evaluate(() => { SillyTavern.getContext().eventSource.once('chat_deleted', name => { window['deletedChat'] = name; }); });
        const deletion = await hold(page, '**/api/chats/delete');
        const started = page.evaluate(async () => (await import('./script.js')).doNewChat({ deleteCurrentChat: true }));
        await deletion.asked;
        await page.evaluate(async id => (await import('./scripts/group-chats.js')).openGroupById(id), group.id);
        deletion.resolve();
        await started;

        expect(await page.evaluate(() => window['deletedChat'])).toBe(chat);
        await post(page, '/api/groups/delete', { id: group.id });
    });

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

    test('keeps the draft when another character is opened while creating the assistant', async ({ page }) => {
        await select(page, second);
        await page.evaluate(async () => (await import('./script.js')).closeCurrentChat());
        const cleanup = await prepareFirstAssistantSend(page);
        const refresh = await hold(page, '**/api/characters/all', { times: 1 });
        const draft = 'A message for the assistant';
        const sending = page.evaluate(async text => (await import('./script.js')).sendChatInput(text), draft);
        try {
            try {
                await refresh.asked;
                await select(page, second);
            } finally {
                refresh.resolve();
                await sending;
            }

            await expect(getMessages(page)).toHaveText([second.greeting]);
            await expect(page.locator('#send_textarea')).toHaveValue(draft);
            expect(await getSavedMessages(page, second)).toEqual([second.greeting]);
        } finally {
            await cleanup();
        }
    });

    test('of the assistant works when it has to be created while the card of a group member is open', async ({ page }) => {
        const group = await openGroup(page);
        const cleanup = await prepareFirstAssistantSend(page);
        try {
            await openMemberCard(page, second);
            await page.evaluate(async () => (await import('./scripts/welcome-screen.js')).openPermanentAssistantChat());

            expect(await getOpenCard(page)).toBe(await getAssistant(page));
            expect(await getSavedMessages(page, second)).toEqual([]);
        } finally {
            await cleanup();
            await post(page, '/api/groups/delete', { id: group.id });
        }
    });

    test('from the start page stops when another character is opened', async ({ page }) => {
        await select(page, second);
        await select(page, first);
        const recent = await page.evaluate(() => SillyTavern.getContext().getCurrentChatId());
        await page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/newchat'));
        await page.evaluate(async () => (await import('./script.js')).closeCurrentChat());

        const answer = await hold(page, '**/api/chats/get');
        await page.locator(`.recentChat[data-file="${recent}"]`).click();
        await answer.asked;
        const opened = select(page, second);
        await expect.poll(() => answer.count, 'the other chat is requested').toBe(2);
        answer.resolve();
        await opened;

        await expect(getMessages(page)).toHaveText([second.greeting]);
        expect(await getChatFiles(page, second), 'no chat was added to the other character').toEqual([`${await getChatName(page, second)}.jsonl`]);
    });

    for (const command of ['/branch-create', '/checkpoint-create mesId=0 Another', '/checkpoint-go 0', '/checkpoint-exit']) {
        test(`with ${command} stops when another character is opened`, async ({ page }) => {
            const run = command => page.evaluate(async command => { await SillyTavern.getContext().executeSlashCommandsWithOptions(command); }, command);
            await select(page, first);
            await run('/checkpoint-create mesId=0 Checkpoint');
            await run('/branch-create');
            expect(await getChatFiles(page, first)).toHaveLength(3);

            const chats = await hold(page, '**/api/characters/chats');
            const opened = run(command);
            await chats.asked;
            await select(page, second);
            chats.resolve();
            await opened;

            await expect(getMessages(page)).toHaveText([second.greeting]);
            expect(await getChatFiles(page, second), 'no chat was added to the other character').toEqual([`${await getChatName(page, second)}.jsonl`]);
        });
    }

    test('while a checkpoint is saved leaves its flag off the new chat', async ({ page }) => {
        await select(page, second);
        await select(page, first);
        const save = await hold(page, '**/api/chats/save');
        const created = page.evaluate(() => SillyTavern.getContext().executeSlashCommandsWithOptions('/checkpoint-create mesId=0 Checkpoint').then(() => { }));
        await save.asked;
        await select(page, second);
        save.resolve();
        await created;

        await expect(getMessages(page)).toHaveText([second.greeting]);
        expect(await page.evaluate(() => SillyTavern.getContext().chat[0].extra?.bookmark_link)).toBeUndefined();
        await expect(page.locator('#chat .mes')).not.toHaveAttribute('bookmark_link', 'Checkpoint');
    });

    test('while the prompts of a checkpoint are saved keeps the checkpoint with its character', async ({ page }) => {
        await select(page, second);
        await select(page, first);
        const save = await hold(page, '**/api/chats/save');
        const created = page.evaluate(async avatar => {
            const { eventSource, eventTypes, characters, selectCharacterById, executeSlashCommandsWithOptions } = SillyTavern.getContext();
            const index = characters.findIndex(x => x.avatar === avatar);
            eventSource.on(eventTypes.ITEMIZED_PROMPTS_SAVED, ({ chatId }) => chatId === 'Checkpoint' && selectCharacterById(index));
            await executeSlashCommandsWithOptions('/checkpoint-create mesId=0 Checkpoint');
        }, second.avatar);
        await expect(getMessages(page)).toHaveText([second.greeting]);
        save.resolve();
        await created;

        expect(await getChatFiles(page, first)).toContain('Checkpoint.jsonl');
        expect(await getChatFiles(page, second)).toEqual([`${await getChatName(page, second)}.jsonl`]);
    });

    test('hides the list of chat files of another character', async ({ page }) => {
        await select(page, first);
        const list = await hold(page, '**/api/chats/search');
        const isDone = page.evaluate(() => $('#option_select_chat').triggerHandler('click'));
        await list.asked;
        await select(page, second);
        list.resolve();
        await isDone;

        await expect(page.locator('#shadow_select_chat_popup')).toBeHidden();
    });

    test('without a file name does nothing', async ({ page }) => {
        await select(page, first);
        const chat = await getChatName(page, first);
        await page.evaluate(() => SillyTavern.getContext().openCharacterChat(undefined));
        expect(await getChatName(page, first)).toBe(chat);
        await expect(getMessages(page)).toHaveText([first.greeting]);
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

async function getChatFiles(page, { avatar }) {
    return Object.values(JSON.parse(await post(page, '/api/characters/chats', { avatar_url: avatar }))).map(x => x.file_name);
}

/** Reads the chat file of the character that is set in its card. */
async function getSavedMessages(page, character) {
    const file_name = await getChatName(page, character);
    return JSON.parse(await post(page, '/api/chats/get', { avatar_url: character.avatar, file_name })).slice(1).map(x => x.mes);
}

/** Opens the card of a group member, as the button in the member list does. The group stays open. */
async function openMemberCard(page, { avatar }) {
    await page.evaluate(async avatar => {
        const { setCharacterId, select_selected_character } = await import('./script.js');
        const index = SillyTavern.getContext().characters.findIndex(x => x.avatar === avatar);
        setCharacterId(index);
        select_selected_character(index);
    }, avatar);
}

async function getOpenCard(page) {
    return await page.evaluate(() => SillyTavern.getContext().characters[SillyTavern.getContext().characterId]?.avatar);
}

async function getAssistant(page) {
    return await page.evaluate(async () => (await import('./scripts/welcome-screen.js')).getPermanentAssistantAvatar());
}

/** Hide an existing assistant on this page only. The refresh after creation will find it again. */
async function prepareFirstAssistantSend(page) {
    const { avatar, exists } = await page.evaluate(async () => {
        const { getPermanentAssistantAvatar } = await import('./scripts/welcome-screen.js');
        const avatar = getPermanentAssistantAvatar();
        const { characters } = SillyTavern.getContext();
        const index = characters.findIndex(c => c.avatar === avatar);
        if (index !== -1) {
            characters.splice(index, 1);
        }
        return { avatar, exists: index !== -1 };
    });
    if (exists) {
        await page.route('**/api/characters/create', route => route.fulfill({ body: avatar }), { times: 1 });
        return () => {};
    }
    return () => post(page, '/api/characters/delete', { avatar_url: avatar, delete_chats: true });
}

/** Holds back the requests to a route until resolve() is called. */
async function hold(page, url, { times } = {}) {
    const asked = Promise.withResolvers();
    const answer = Promise.withResolvers();
    const held = { count: 0, asked: asked.promise, resolve: answer.resolve };
    await page.route(url, async route => {
        held.count++;
        asked.resolve();
        await answer.promise;
        await route.continue();
    }, { times });
    return held;
}
