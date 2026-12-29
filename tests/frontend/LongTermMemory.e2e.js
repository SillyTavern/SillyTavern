import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

// Address of a disposable Hindsight server. Its language model has to keep every line of a chat as a fact.
const HINDSIGHT_URL = process.env.HINDSIGHT_TEST_URL;
// Its API key, if it needs one.
const HINDSIGHT_KEY = process.env.HINDSIGHT_TEST_KEY;
// Address of such a language model, if the server has the package sillytavern-hindsight. Hindsight is installed if it is not there yet.
const MODEL_URL = process.env.HINDSIGHT_TEST_MODEL_URL;

test.describe.configure({ mode: 'serial' });
// eslint-disable-next-line playwright/no-skipped-test
test.skip(!HINDSIGHT_URL && !MODEL_URL, 'Needs HINDSIGHT_TEST_URL or HINDSIGHT_TEST_MODEL_URL');

/** Opens SillyTavern with a text API that gives the replies in order. Returns the prompts that were sent. */
async function setup(page, replies, profiles = []) {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.main_api = 'kobold';
        settings.extension_settings.connectionManager = { selectedProfile: null, profiles };
        // A page that is closed can still save what the test before has changed.
        delete settings.extension_settings.long_term_memory;
        settings.kai_settings = { ...settings.kai_settings, streaming_kobold: false, api_server: 'http://127.0.0.1:1/api' };
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response, json: data });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    await page.route('**/api/backends/kobold/status', route => route.fulfill({ json: { model: 'Test', koboldUnitedVersion: '1.2.5', koboldCppVersion: '1.0' } }));
    const prompts = [];
    await page.route('**/api/backends/kobold/generate', route => {
        prompts.push(route.request().postDataJSON().prompt);
        return route.fulfill({ json: { results: [{ text: replies.shift() ?? 'Yes.' }] } });
    });
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });
    await page.evaluate(() => $('#api_button').trigger('click'));
    await page.waitForFunction(() => window.SillyTavern.getContext().onlineStatus === 'Test');
    return prompts;
}

/** Runs a script like the user. Returns what it leaves in the pipe. */
const run = (page, script) => page.evaluate(async script => {
    const result = await window.SillyTavern.getContext().executeSlashCommandsWithOptions(script, { handleParserErrors: false });
    return result.pipe;
}, script);

const call = (page, path, body) => page.evaluate(async ([path, body]) => {
    const { getRequestHeaders } = window.SillyTavern.getContext();
    const response = await fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    return response.headers.get('content-type')?.includes('json') ? response.json() : response.text();
}, [path, body]);

/** Deletes what this or an earlier run has left. */
async function reset(page) {
    await call(page, '/api/secrets/write', { key: 'api_key_hindsight', value: HINDSIGHT_KEY ?? '', label: 'Test' });
    await call(page, '/api/memory/clear', {});
    await call(page, '/api/memory/settings', { enabled: false, local: true, url: '', deletedChats: 'forget' });
}

/** Creates a character with this name and opens a new chat with it. */
const openCharacter = (page, name) => page.evaluate(async name => {
    const { getRequestHeaders, getCharacters, selectCharacterById } = window.SillyTavern.getContext();
    const body = new FormData();
    body.append('ch_name', name);
    body.append('first_mes', 'Hello there.');
    await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body });
    await getCharacters();
    await selectCharacterById(window.SillyTavern.getContext().characters.findIndex(x => x.name === name));
}, name);

async function say(page, text) {
    const count = await page.locator('#chat .mes').count();
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_textarea').press('Enter');
    await expect(page.locator('#chat .mes')).toHaveCount(count + 2);
    await expect(page.locator('body')).not.toHaveAttribute('data-generating', 'true');
}

/** Opens the window with the memories. Returns what is needed to find things in it. */
async function openManager(page) {
    await page.evaluate(() => $('#long_term_memory_wand').trigger('click'));
    const manager = page.locator('.long_term_memory_manager');
    const entry = text => manager.locator('.long_term_memory_entry').filter({ hasText: text });
    return {
        manager, entry,
        list: manager.locator('[data-part="list"]'),
        fact: text => manager.locator('.long_term_memory_fact').filter({ hasText: text }),
        open: view => manager.locator(`[data-view="${view}"]`).click(),
    };
}

async function closeManager(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
}

/** Opens a new chat. The button for it is locked during a reply, so this waits for the end of it too. */
const newChat = page => page.evaluate(async () => {
    const script = await import('/script.js');
    while (script.is_send_press || script.swipeState !== 'none') {
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    await script.doNewChat();
});

/** Gets another address of the same server on this computer. For SillyTavern, it is another server. */
const getOtherAddress = url => url.includes('localhost') ? url.replace('localhost', '127.0.0.1') : url.replace('127.0.0.1', 'localhost');

/** Goes to the settings of the extension, or closes them again. */
const toggleSettings = page => page.locator('#extensions-settings-button .drawer-toggle').click();

/** Waits until everything that the chats contain was learned, and everything else is deleted. */
async function waitForMemory(page, ready) {
    await expect(async () => {
        const status = await call(page, '/api/memory/status', { chat: null });
        expect(status).toMatchObject({ problem: '', waiting: 0, deleting: 0, ready });
    }).toPass({ timeout: 40000 });
}

test('characters remember other chats, but not a swipe that is gone or a deleted chat', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    test.setTimeout(120000);
    const prompts = await setup(page, ['Meet me at the harbor.', 'Meet me at the lighthouse.', 'Of course.']);
    await reset(page);

    await page.locator('#extensions-settings-button .drawer-toggle').click();
    await page.locator('.long_term_memory_settings .inline-drawer-toggle').click();
    await page.locator('#long_term_memory_server').selectOption('external');
    await page.locator('#long_term_memory_url').fill(HINDSIGHT_URL);
    await page.locator('#long_term_memory_connect').click();
    await expect(page.locator('#long_term_memory_status')).toHaveText('Disabled');
    await page.evaluate(() => $('#vectors_enabled_chats').prop('checked', true).trigger('input'));
    await page.locator('label[for="long_term_memory_enabled"]').click();
    // Both would bring back the same messages.
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(page.locator('#vectors_enabled_chats')).not.toBeChecked();
    await expect(page.locator('#long_term_memory_status')).toHaveText('0 learned');
    await page.locator('#extensions-settings-button .drawer-toggle').click();

    await openCharacter(page, `Sera ${Date.now()}`);
    await say(page, 'My sister plays the cello in Kyoto.');
    await page.locator('#chat .last_mes .swipe_right').click();
    await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('Meet me at the lighthouse.');
    const firstChat = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());

    await newChat(page);
    await waitForMemory(page, 1);
    await say(page, 'Where does my sister live, and where do we meet?');
    expect(prompts.at(-1)).toContain('My sister plays the cello in Kyoto.');
    expect(prompts.at(-1)).toContain('Meet me at the lighthouse.');
    expect(prompts.at(-1)).not.toContain('harbor');

    // The window shows what was used, and where it comes from.
    const { manager, entry, list, open } = await openManager(page);
    await open('used');
    await expect(entry('lighthouse').first()).toContainText(firstChat);
    await open('chat');
    await expect(list).toContainText('Not learned yet');
    await manager.locator('[data-action="add"]').click();
    await manager.locator('textarea').fill('Sera is afraid of storms.');
    await manager.locator('textarea').press('Control+Enter');
    await expect(entry('Sera is afraid of storms.')).toContainText('Added manually');
    await closeManager(page);

    const avatar = await page.evaluate(() => {
        const { characters, characterId } = window.SillyTavern.getContext();
        return characters[characterId].avatar;
    });
    await call(page, '/api/chats/delete', { avatar_url: avatar, chatfile: `${firstChat}.jsonl` });
    await say(page, 'Where does my sister live, and is there a storm?');
    expect(prompts.at(-1)).not.toContain('Kyoto');
    expect(prompts.at(-1)).not.toContain('lighthouse');
    await newChat(page);
    await waitForMemory(page, 3);
    await say(page, 'Is there a storm?');
    expect(prompts.at(-1)).toContain('Sera is afraid of storms.');

    // A chat that only knows itself.
    await openManager(page);
    await manager.locator('.inline-drawer-toggle').click();
    await manager.locator('#long_term_memory_mode').selectOption('isolated');
    await expect(list).not.toContainText('afraid of storms');
    await closeManager(page);
    await say(page, 'Is there a storm now?');
    expect(prompts.at(-1)).not.toContain('afraid of storms');

    await reset(page);
});

test('the user can correct, pin, share and forget memories, and go to their messages', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    test.setTimeout(120000);
    const prompts = await setup(page, ['How nice.', 'I like storms.']);
    await reset(page);
    await call(page, '/api/memory/settings', { local: false, url: HINDSIGHT_URL });
    expect(await run(page, '/memory on')).toBe('true');
    const name = `Vera ${Date.now()}`;
    await openCharacter(page, name);
    await say(page, 'My sister plays the cello in Kyoto.');
    await say(page, 'The old bridge is closed.');
    const firstChat = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
    await newChat(page);
    await waitForMemory(page, 2);

    const { manager, entry, list, fact, open } = await openManager(page);
    await open('known');
    await expect(manager.locator('.long_term_memory_fact')).toHaveCount(4);
    await manager.locator('[data-part="search"]').fill('SISTER kyoto');
    await expect(manager.locator('.long_term_memory_fact')).toHaveCount(1);

    // Escape only closes the editor.
    await fact('Kyoto').locator('[data-action="edit"]').click();
    await manager.locator('textarea').fill('Nothing.');
    await manager.locator('textarea').press('Escape');
    await expect(manager.locator('textarea')).toHaveCount(0);
    await expect(fact('Kyoto').locator('[data-action="edit"]')).toBeFocused();
    await fact('Kyoto').locator('[data-action="edit"]').click();
    await manager.locator('textarea').fill('The sister plays the viola in <b>Osaka</b>.');
    await manager.locator('[data-action="save"]').click();
    // It does not fit to the search any more.
    await expect(manager.locator('.long_term_memory_fact')).toHaveCount(0);
    await manager.locator('[data-part="search"]').fill('');
    await expect(fact('<b>Osaka</b>')).toContainText('(edited)');
    await fact('Osaka').locator('[data-action="pin"]').click();
    await expect(fact('Osaka').locator('[data-action="pin"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(manager.locator('[data-part="summary"]')).toContainText(/Pinned: 1 \(~\d+ tokens\)/);
    await manager.locator('[data-action="only-pinned"]').click();
    await expect(manager.locator('.long_term_memory_fact')).toHaveCount(1);
    await manager.locator('[data-action="only-pinned"]').click();

    await fact('bridge').locator('[data-action="forget"]').click();
    await expect(list).toContainText('Deleted');
    await page.keyboard.press('Enter');
    await expect(fact('bridge')).toHaveCount(1);
    await fact('bridge').locator('[data-action="forget"]').click();
    await fact('I like storms').locator('[data-action="edit"]').click();
    await manager.locator('[data-part="scope"]').selectOption('global');
    await expect(manager.locator('.long_term_memory_editor')).toContainText('The memory is kept');
    await manager.locator('[data-action="save"]').click();
    await open('all');
    await expect(entry('I like storms')).toContainText('All characters and personas');
    await expect(list).not.toContainText('bridge');
    await expect(entry('Osaka')).toContainText(`${name} with`);
    await closeManager(page);

    // What is pinned is there without a question that fits.
    await waitForMemory(page, 3);
    await say(page, 'Good morning!');
    expect(prompts.at(-1)).toContain('Osaka');
    expect(prompts.at(-1)).not.toContain('Kyoto');
    expect(prompts.at(-1)).not.toContain('bridge');

    // A search that is slower than the next one does not replace its result.
    let finishNewer;
    const isNewerDone = new Promise(resolve => { finishNewer = resolve; });
    await page.route('**/api/memory/recall', async route => {
        if (!route.request().postData().includes('slow question')) {
            return route.continue();
        }
        await isNewerDone;
        await route.fulfill({ json: { memories: [{ id: '', text: 'Too late.', sources: [] }] } });
    });
    const startSearch = text => page.evaluate(mes => window.longTermMemory_recall([{ mes, is_user: true }], 0, null, 'normal'), text);
    const olderRequest = page.waitForRequest('**/api/memory/recall');
    const older = startSearch('slow question');
    await olderRequest;
    await startSearch('quick question');
    finishNewer();
    await older;
    const { value } = await page.evaluate(() => window.SillyTavern.getContext().extensionPrompts.long_term_memory);
    expect(value).toContain('Osaka');
    expect(value).not.toContain('Too late');
    await page.unroute('**/api/memory/recall');

    // It leads to the messages, also in another chat.
    await openManager(page);
    await open('known');
    await entry('Osaka').locator('[data-action="go"]').click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.locator('#chat')).toContainText('My sister plays the cello in Kyoto.');
    expect(await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId())).toBe(firstChat);

    // Without a chat, there is everything.
    await run(page, '/closechat');
    await page.waitForFunction(() => !window.SillyTavern.getContext().getCurrentChatId());
    await openManager(page);
    await expect(manager.locator('[data-view="known"]')).toBeDisabled();
    await expect(entry('I like storms')).toHaveCount(1);
    await expect(entry('Osaka')).toHaveCount(1);
    await closeManager(page);
    await reset(page);
});

test('the window only asks for what it shows, and does not disturb someone who writes', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    await setup(page, []);
    await reset(page);
    await call(page, '/api/memory/settings', { local: false, url: HINDSIGHT_URL });
    expect(await run(page, '/memory on')).toBe('true');

    const requests = [];
    let finishCounting = () => { };
    const isCounted = new Promise(resolve => { finishCounting = () => resolve(); });
    let finishSearch = () => { };
    const isFound = new Promise(resolve => { finishSearch = () => resolve(); });
    await page.route('**/api/memory/list', async route => {
        const { limit, search, isQuick } = route.request().postDataJSON();
        requests.push({ limit, search, isQuick });
        isQuick || await isCounted;
        search !== 'slow' || await isFound;
        const entries = Array.from({ length: limit }, (_, i) => ({ source: { id: `s${i}`, avatar: 'x.png', file: 'One', first: i, last: i, date: '' }, state: 'ready', error: '', facts: [{ id: `f${i}`, text: `Memory ${i} ${search}`, isPinned: false, isEdited: false }] }));
        await route.fulfill({ json: { problem: '', entries, isComplete: !isQuick || !!search, hasMore: true, count: isQuick && !search ? limit : 99784, empty: 0, pinned: [], owners: ['avatar:x.png'], personas: [] } });
    });
    const { manager, fact } = await openManager(page);
    const summary = manager.locator('[data-part="summary"]');
    await expect(manager.locator('.long_term_memory_entry')).toHaveCount(100);
    await expect(summary).toHaveText('Counting…');
    await fact(/Memory 7(?!\d)/).locator('[data-action="edit"]').click();
    await manager.locator('.long_term_memory_editor textarea').fill('Half a sentence');
    finishCounting();
    await expect(summary).toHaveText('Memories: 99784');
    await expect(manager.locator('.long_term_memory_editor textarea')).toHaveValue('Half a sentence');
    await manager.locator('[data-action="cancel"]').click();

    await manager.locator('[data-action="more"]').click();
    await expect(manager.locator('.long_term_memory_entry')).toHaveCount(200);
    await manager.locator('[data-part="search"]').fill('lantern');
    await expect(fact('Memory 0 lantern')).toBeVisible();
    await expect(manager.locator('.long_term_memory_entry')).toHaveCount(100);
    expect(requests.at(-1)).toEqual({ limit: 100, search: 'lantern', isQuick: true });

    // What is found too late waits until the user is done.
    await manager.locator('[data-part="search"]').fill('slow');
    await expect.poll(() => requests.at(-1).search).toBe('slow');
    await fact(/Memory 7(?!\d)/).locator('[data-action="edit"]').click();
    await manager.locator('.long_term_memory_editor textarea').fill('Half a sentence');
    const answer = page.waitForResponse('**/api/memory/list');
    finishSearch();
    await (await answer).finished();
    await expect(manager.locator('.long_term_memory_editor textarea')).toHaveValue('Half a sentence');
    await manager.locator('[data-action="cancel"]').click();
    await expect(fact('Memory 0 slow')).toBeVisible();

    // Otherwise, Escape only empties it.
    await manager.locator('[data-part="search"]').fill('');
    await closeManager(page);
    await reset(page);
});

test('the memories of a group lead to its chats', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    test.setTimeout(120000);
    await setup(page, []);
    await reset(page);
    await call(page, '/api/memory/settings', { local: false, url: HINDSIGHT_URL });
    expect(await run(page, '/memory on')).toBe('true');
    await openCharacter(page, `Lio ${Date.now()}`);
    const group = await page.evaluate(async () => {
        const { characters, characterId, getRequestHeaders } = window.SillyTavern.getContext();
        const { getGroups, openGroupById } = await import('/scripts/group-chats.js');
        const chats = [1, 2].map(x => `Crew ${x} ${Date.now()}`);
        const response = await fetch('/api/groups/create', {
            method: 'POST', headers: getRequestHeaders(),
            body: JSON.stringify({ name: 'The crew', members: [characters[characterId].avatar], chat_id: chats[0], chats, activation_strategy: 1 }),
        });
        const { id } = await response.json();
        await getGroups();
        await openGroupById(id);
        return { id, chats };
    });
    await say(page, 'We sail to the amber island.');
    const openSecond = () => page.evaluate(async ({ id, chats }) => (await import('/scripts/group-chats.js')).openGroupChat(id, chats[1]), group);
    await openSecond();
    await waitForMemory(page, 1);

    const { entry, open } = await openManager(page);
    await open('all');
    await expect(entry('amber island')).toContainText('The crew with');
    await entry('amber island').locator('[data-action="go"]').click();
    await expect(page.locator('#chat')).toContainText('We sail to the amber island.');
    await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0));
    await expect(page.locator('#chat')).not.toContainText('amber island');
    await openManager(page);
    await open('all');
    await entry('amber island').locator('[data-action="go"]').click();
    await expect(page.locator('#chat')).toContainText('We sail to the amber island.');
    expect(await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId())).toBe(group.chats[0]);
    await reset(page);
});

test('scripts and other extensions can use memory, and a chat can be private', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    test.setTimeout(120000);
    const prompts = await setup(page, []);
    await reset(page);
    expect(await run(page, '/memory-state')).toBe('setup');
    expect(await run(page, '/memory-search cello | /echo {{pipe}} | /pass x{{pipe}}')).toBe('x');
    await call(page, '/api/memory/settings', { local: false, url: HINDSIGHT_URL });
    expect(await run(page, '/memory')).toBe('false');
    expect(await run(page, '/memory on')).toBe('true');
    expect(await run(page, '/memory nonsense')).toBe('');
    expect(await run(page, '/memory-state')).toBe('ready');
    // Without a chat, nothing happens.
    expect(await run(page, '/memory-add Nobody hears this')).toBe('');
    expect(await run(page, '/memory-chat-mode off')).toBe('');
    expect(await run(page, '/memory-list return=object')).toBe('[]');

    await openCharacter(page, `Ines ${Date.now()}`);
    await say(page, 'My sister plays the cello in Kyoto.');
    const getChatId = () => page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
    const firstChat = await getChatId();
    await newChat(page);
    await waitForMemory(page, 1);
    const id = await run(page, '/memory-add scope=character Ines is afraid of storms.');
    expect(id).toMatch(/^note-/);
    await waitForMemory(page, 2);
    expect(await run(page, '/memory-search tokens=200 Where does my sister live?')).toContain('Kyoto');
    expect(await run(page, '/let x {: /memory-search storms | /return {{pipe}} :} | /:x')).toContain('afraid of storms');
    expect(await run(page, `/memory-edit id=${id} Ines is very afraid of storms.`)).toBe(id);
    expect(await run(page, `/memory-pin id=${id}`)).toBe(id);
    expect(await run(page, '/memory-edit id=nothing Nobody.')).toBe('');
    expect(await run(page, '/memory-list')).toMatch(/very afraid[^]*Kyoto/);
    expect(await run(page, '/memory-list limit=1')).toBe('Ines is very afraid of storms.');
    expect(await run(page, '/memory-list from=chat')).toBe('');
    expect(JSON.parse(await run(page, '/memory-list return=object'))[0]).toMatchObject({ id, state: 'ready', facts: [{ id, isPinned: true }], source: { note: 'character' } });
    await waitForMemory(page, 2);

    // A disabled chat keeps its memories, but nobody gets them until it is enabled again.
    const secondChat = await getChatId();
    const openChat = async file => {
        await page.evaluate(file => window.SillyTavern.getContext().openCharacterChat(file), file);
        await expect.poll(() => run(page, '/memory-chat-mode')).not.toBe('');
    };
    for (const mode of ['off', 'shared']) {
        await openChat(firstChat);
        expect(await run(page, `/memory-chat-mode ${mode}`)).toBe(mode);
        await openChat(secondChat);
        await waitForMemory(page, 2);
        expect((await run(page, '/memory-search Where does my sister live?')).includes('Kyoto')).toBe(mode === 'shared');
    }

    // A private chat knows what the others know, but tells them nothing.
    await say(page, 'Nice to see you.');
    expect(await run(page, '/memory-chat-learning')).toBe('true');
    expect(await run(page, '/memory-chat-learning off')).toBe('false');
    await say(page, 'Where does my sister live? I found an amulet.');
    expect(prompts.at(-1)).toContain('Kyoto');
    expect(JSON.parse(await run(page, '/memory-used return=object'))[0]).toMatchObject({ text: expect.any(String), sources: [expect.any(Object)] });
    expect(await run(page, '/memory-chat-mode off')).toBe('off');
    expect(await run(page, '/memory-chat-mode shared || /memory-chat-learning')).toBe('false');
    const privateChat = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
    await newChat(page);
    await waitForMemory(page, 2);
    expect(await run(page, '/memory-search return=object amulet')).not.toContain('amulet');

    // The same for extensions.
    const result = await page.evaluate(async id => {
        const { memory } = window.SillyTavern.getContext();
        return {
            state: memory.getState(),
            found: await memory.search('storms'),
            edited: await memory.edit(id, { isPinned: false }),
            isEditedWrong: await memory.edit(id, { text: ' ' }),
            isForgotten: await memory.forget(id),
            isForgottenTwice: await memory.forget(id),
            isSet: await memory.setChat({ mode: 'isolated' }),
            isSetWrong: await memory.setChat(/** @type {any} */ ({ mode: 'nonsense' })),
            chat: memory.getChat(),
            list: await memory.list({ from: 'chat' }),
        };
    }, id);
    expect(result).toMatchObject({ state: 'ready', edited: id, isEditedWrong: '', isForgotten: true, isForgottenTwice: false, isSet: true, isSetWrong: false, chat: { mode: 'isolated', learn: true }, list: [] });
    expect(result.found.map(x => x.text).join()).toContain('afraid of storms');

    // The user can be asked what happens to the memories of a deleted chat.
    await call(page, '/api/memory/settings', { deletedChats: 'ask' });
    const avatar = await page.evaluate(() => window.SillyTavern.getContext().characters[window.SillyTavern.getContext().characterId].avatar);
    const chats = Object.values(await call(page, '/api/characters/chats', { avatar_url: avatar, simple: true })).map(x => x.file_name);
    const current = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
    for (const file of chats.filter(x => ![`${current}.jsonl`, `${privateChat}.jsonl`].includes(x))) {
        await call(page, '/api/chats/delete', { avatar_url: avatar, chatfile: file });
    }
    expect(await run(page, '/memory-state')).toBe('ready');
    await page.locator('#extensions-settings-button .drawer-toggle').click();
    await page.locator('.long_term_memory_settings .inline-drawer-toggle').click();
    await expect(page.locator('dialog[open]')).toContainText('Delete memories of deleted chats?');
    await page.locator('dialog[open] .popup-button-ok').click();
    await waitForMemory(page, 0);

    await reset(page);
});

test('nothing breaks while the extension is turned off', async ({ page }) => {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.extension_settings.disabledExtensions = ['long-term-memory'];
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response, json: data });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    await testSetup.awaitST({ page });
    const result = await page.evaluate(async () => {
        const { memory } = window.SillyTavern.getContext();
        return [memory.getState(), await memory.search('x'), memory.getUsed(), await memory.list(), await memory.add('x'), await memory.edit('x', { isPinned: true }), await memory.forget('x'), memory.getChat(), await memory.setChat({ mode: 'off' })];
    });
    expect(result).toEqual(['disabled', [], [], [], '', '', false, null, false]);
    await expect(page.locator('.long_term_memory_settings')).toHaveCount(0);
});

test('the settings decide what is learned and how memories get into the prompt', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    test.setTimeout(120000);
    const prompts = await setup(page, []);
    await reset(page);
    await call(page, '/api/memory/settings', { enabled: true, local: false, url: HINDSIGHT_URL, learn: true, extract: true, summarize: true, includeHidden: false, newChats: 'shared' });

    await toggleSettings(page);
    await page.locator('.long_term_memory_settings .inline-drawer-toggle').click();
    await expect(page.locator('#long_term_memory_status')).toHaveText('0 learned');
    await page.locator('label[for="long_term_memory_dates"]').click();
    await page.locator('input[name="long_term_memory_position"][value="2"]').check();
    await toggleSettings(page);

    await openCharacter(page, `Nyx ${Date.now()}`);
    await say(page, 'My sister plays the cello in Kyoto.');
    await newChat(page);
    await waitForMemory(page, 1);
    await say(page, 'Where does my sister live?');
    const date = await page.evaluate(() => window.SillyTavern.libs.moment().format('ll'));
    expect(prompts.at(-1)).toContain(`- (${date}) `);
    expect(prompts.at(-1).indexOf('Kyoto')).toBeLessThan(prompts.at(-1).indexOf('Hello there.'));

    await toggleSettings(page);
    await page.locator('label[for="long_term_memory_recall"]').click();
    await page.locator('label[for="long_term_memory_learn"]').click();
    await expect(page.locator('#long_term_memory_status')).toContainText('Learning disabled');
    await page.locator('label[for="long_term_memory_extract"]').click();
    await expect(page.locator('#long_term_memory_summarize')).toBeDisabled();
    await page.locator('#long_term_memory_new_chats').selectOption('isolated');
    await expect(async () => {
        const { settings } = await call(page, '/api/memory/status', { chat: null });
        expect(settings).toMatchObject({ learn: false, extract: false, summarize: true, newChats: 'isolated' });
    }).toPass();
    await toggleSettings(page);
    await say(page, 'And where does my sister live now?');
    expect(prompts.at(-1)).not.toContain('Kyoto');

    await call(page, '/api/memory/settings', { learn: true, extract: true, newChats: 'shared' });
    await reset(page);
});

test('a search contains only what was said, and knows where the prompt begins', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    const prompts = await setup(page, ['The harbor is closed.']);
    await reset(page);
    await call(page, '/api/memory/settings', { local: false, url: HINDSIGHT_URL });
    await page.evaluate(() => { window.SillyTavern.getContext().extensionSettings.vectors.enabled_chats = true; });
    await run(page, '/memory on');
    await expect(page.locator('.toast-warning')).toContainText('Vector Storage is also enabled for chat messages.');
    await page.evaluate(() => { window.SillyTavern.getContext().extensionSettings.vectors.enabled_chats = false; });
    await openCharacter(page, `Cleo ${Date.now()}`);
    await say(page, 'Where do we go?');
    // An old chat whose beginning does not fit. Nothing is known about it yet.
    await page.evaluate(() => {
        const { chat, chatMetadata, maxContext, powerUserSettings } = window.SillyTavern.getContext();
        powerUserSettings.reasoning.add_to_prompts = true;
        chat[0].mes = 'word '.repeat(maxContext);
        chat[1].extra.files = [{ name: 'diary.txt', text: 'Written in the diary.', size: 21 }];
        chat[2].extra.reasoning = 'Thought in secret.';
        delete chatMetadata.lastInContextMessageId;
    });
    const recalled = page.waitForRequest('**/api/memory/recall');
    await say(page, 'And now?');
    const { query, conversation, contextStart } = (await recalled).postDataJSON();
    expect(prompts.at(-1)).toContain('Thought in secret.');
    expect(query).toBe('And now?');
    expect(conversation).toBe('The harbor is closed.\nAnd now?');
    expect(contextStart).toBe(1);
});

test('on another server, the user decides whether the chats are learned again', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    test.setTimeout(120000);
    const otherUrl = getOtherAddress(HINDSIGHT_URL);
    await setup(page, []);
    await reset(page);
    await call(page, '/api/memory/settings', { local: false, url: HINDSIGHT_URL });
    await run(page, '/memory on');
    await openCharacter(page, `Ada ${Date.now()}`);
    await say(page, 'My sister plays the cello in Kyoto.');
    await newChat(page);
    await waitForMemory(page, 1);

    await toggleSettings(page);
    await page.locator('.long_term_memory_settings .inline-drawer-toggle').click();
    const status = page.locator('#long_term_memory_status');
    const relearn = page.locator('#long_term_memory_relearn');
    await expect(status).toHaveText('1 learned');
    await expect(relearn).toBeHidden();
    await page.locator('#long_term_memory_url').fill(otherUrl);
    await page.locator('#long_term_memory_connect').click();
    await expect(page.locator('dialog[open]')).toContainText('Change the Hindsight server?');
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(status).toHaveText('0 learned · 1 missing');
    expect(await run(page, '/memory-search cello')).toBe('');

    await relearn.click();
    await expect(page.locator('dialog[open]')).toContainText('Relearn 1 exchanges?');
    await expect(page.locator('dialog[open]')).toContainText(/Estimated usage: ~\d\.\dK tokens/);
    await page.locator('dialog[open] .popup-button-cancel').click();
    await expect(status).toHaveText('0 learned · 1 missing');
    await relearn.click();
    await page.locator('dialog[open] .popup-button-ok').click();
    await waitForMemory(page, 1);
    await expect(status).toHaveText('1 learned');
    await expect(relearn).toBeHidden();
    expect(await run(page, '/memory-search cello')).toContain('Kyoto');
    expect(await run(page, '/memory-relearn')).toBe('0');

    await page.locator('#long_term_memory_clear').click();
    await expect(page.locator('dialog[open]')).toContainText(`Previously used servers keep their copy: ${HINDSIGHT_URL}`);
    await page.locator('dialog[open] .popup-button-cancel').click();
    await reset(page);
});

test('an old chat is learned as a whole, with an estimate, progress and a way to cancel', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!HINDSIGHT_URL, 'Needs HINDSIGHT_TEST_URL');
    test.setTimeout(120000);
    await setup(page, []);
    await reset(page);
    await call(page, '/api/memory/settings', { local: false, url: HINDSIGHT_URL });
    await run(page, '/memory on');
    await openCharacter(page, `Ida ${Date.now()}`);
    await page.evaluate(async () => {
        const { chat, saveChat, reloadCurrentChat, name1, name2 } = window.SillyTavern.getContext();
        for (let i = 0; i < 60; i++) {
            const isUser = i % 2 === 0;
            chat.push({ name: isUser ? name1 : name2, is_user: isUser, is_system: false, send_date: new Date(Date.parse('2025-01-01') + i * 60000).toISOString(), mes: `Lantern number ${i} is lit.`, extra: {} });
        }
        chat[0].send_date = new Date(Date.parse('2025-01-01') - 60000).toISOString();
        await saveChat();
        await reloadCurrentChat();
    });
    // It is older than the memory, so nothing of it is learned without asking.
    const getChat = async () => (await page.evaluate(() => fetch('/api/memory/status', {
        method: 'POST', headers: window.SillyTavern.getContext().getRequestHeaders(),
        body: JSON.stringify({ chat: { avatar: window.SillyTavern.getContext().characters[window.SillyTavern.getContext().characterId].avatar, file: window.SillyTavern.getContext().getCurrentChatId() } }),
    }).then(x => x.json())));
    await expect(async () => expect((await getChat()).chat).toMatchObject({ total: 30, unlearned: 30 })).toPass({ timeout: 20000 });
    expect((await getChat()).waiting).toBe(0);

    const { manager } = await openManager(page);
    const status = manager.locator('.long_term_memory_status');
    const cancel = manager.locator('[data-action="cancel-learning"]');
    await manager.locator('[data-part="chat"] .inline-drawer-toggle').click();
    await expect(cancel).toBeHidden();
    await manager.locator('[data-action="learn-chat"]').click();
    const popup = page.locator('dialog[open]').last();
    await expect(popup).toContainText('Sends 30 exchanges to Hindsight and its language model.');
    await expect(popup).toContainText(/Estimated usage: ~\d+K tokens\. This may incur usage charges\./);
    await popup.locator('.popup-button-ok').click();
    await expect(status).toContainText(/Learning: [1-9]\d* \/ 30/, { timeout: 20000 });
    await cancel.click();
    await expect(cancel).toBeHidden();
    await expect(status).toHaveText(/^\d+ learned · \d+ missing$/, { timeout: 20000 });
    const { ready, lost } = await getChat();
    expect(ready + lost).toBe(30);
    expect(lost).toBeGreaterThan(0);
    await closeManager(page);
    expect(await run(page, '/memory-cancel-learning')).toBe('0');
    await reset(page);
});

test('SillyTavern runs Hindsight and lets it use a saved connection', async ({ page }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!MODEL_URL, 'Needs HINDSIGHT_TEST_MODEL_URL');
    test.setTimeout(900000);
    const profile = { id: 'memory-test', name: 'Model for memories', mode: 'cc', api: 'custom', 'api-url': MODEL_URL, model: 'scripted', exclude: [] };
    const prompts = await setup(page, [], [profile]);
    await call(page, '/api/memory/settings', { enabled: false, local: true });
    const { id } = await call(page, '/api/secrets/write', { key: 'api_key_custom', value: 'key-for-memories', label: 'Test' });

    await toggleSettings(page);
    await page.locator('.long_term_memory_settings .inline-drawer-toggle').click();
    await expect(page.locator('#long_term_memory_url')).toBeHidden();
    await expect(page.locator('#long_term_memory_install, #long_term_memory_uninstall').filter({ visible: true })).toHaveCount(1);
    const { installation } = await call(page, '/api/memory/status', { chat: null });
    // eslint-disable-next-line playwright/no-conditional-in-test
    if (installation.state === 'missing') {
        await page.locator('#long_term_memory_install').click();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(page.locator('#long_term_memory_status')).toContainText(/Step \d of 5/);
        await expect(page.locator('#long_term_memory_cancel_install')).toBeVisible();
        await expect(page.locator('#long_term_memory_uninstall')).toBeVisible({ timeout: 600000 });
    }
    await page.locator('#long_term_memory_model').selectOption(profile.id);
    await expect(page.locator('#long_term_memory_status')).toHaveText('Disabled');
    await page.locator('label[for="long_term_memory_enabled"]').click();
    await expect(page.locator('#long_term_memory_status')).toContainText('Hindsight is starting');
    await expect(page.locator('#long_term_memory_status')).toHaveText('0 learned', { timeout: 300000 });
    await toggleSettings(page);

    await openCharacter(page, `Mira ${Date.now()}`);
    await say(page, 'My sister plays the cello in Kyoto.');
    await newChat(page);
    await waitForMemory(page, 1);
    await say(page, 'Where does my sister live?');
    expect(prompts.at(-1)).toContain('My sister plays the cello in Kyoto.');

    await call(page, '/api/memory/clear', {});
    await call(page, '/api/memory/settings', { enabled: false });
    await call(page, '/api/memory/model', { model: null });
    await call(page, '/api/secrets/delete', { key: 'api_key_custom', id });
});
