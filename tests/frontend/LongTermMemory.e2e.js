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

async function closePanel(page) {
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
    await expect(page.locator('#long_term_memory_status')).toHaveText(/^Off/);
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

    // The panel shows what was used, and where it comes from.
    await page.evaluate(() => $('#long_term_memory_wand').trigger('click'));
    const panel = page.locator('.long_term_memory_panel');
    await expect(panel.locator('[data-part="recalled"]')).toContainText('lighthouse');
    await expect(panel.locator('[data-part="recalled"]')).toContainText(firstChat);
    await expect(panel.locator('[data-part="learned"]')).toContainText('as soon as the chat goes on');
    await panel.locator('[data-part="note"]').fill('Sera is afraid of storms.');
    await panel.locator('[data-action="add-note"]').click();
    await expect(panel.locator('[data-part="notes"]')).toContainText('Sera is afraid of storms.');
    await closePanel(page);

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
    await page.evaluate(() => $('#long_term_memory_wand').trigger('click'));
    await panel.locator('#long_term_memory_mode').selectOption('isolated');
    await closePanel(page);
    await say(page, 'Is there a storm now?');
    expect(prompts.at(-1)).not.toContain('afraid of storms');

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
    await newChat(page);
    await waitForMemory(page, 1);
    const id = await run(page, '/memory-add scope=character Ines is afraid of storms.');
    expect(id).toMatch(/^note-/);
    await waitForMemory(page, 2);
    expect(await run(page, '/memory-search tokens=200 Where does my sister live?')).toContain('Kyoto');
    expect(await run(page, '/let x {: /memory-search storms | /return {{pipe}} :} | /:x')).toContain('afraid of storms');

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
            isForgotten: await memory.forget(id),
            isForgottenTwice: await memory.forget(id),
            isSet: await memory.setChat({ mode: 'isolated' }),
            isSetWrong: await memory.setChat(/** @type {any} */ ({ mode: 'nonsense' })),
            chat: memory.getChat(),
            list: await memory.list(),
        };
    }, id);
    expect(result).toMatchObject({ state: 'ready', isForgotten: true, isForgottenTwice: false, isSet: true, isSetWrong: false, chat: { mode: 'isolated', learn: true }, list: [] });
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
    await expect(page.locator('dialog[open]')).toContainText('Forget the deleted chats too?');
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
        return [memory.getState(), await memory.search('x'), memory.getUsed(), await memory.list(), await memory.add('x'), await memory.forget('x'), memory.getChat(), await memory.setChat({ mode: 'off' })];
    });
    expect(result).toEqual(['disabled', [], [], [], '', false, null, false]);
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
    await expect(page.locator('#long_term_memory_status')).toContainText('Learning is paused');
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
    await expect(page.locator('#long_term_memory_status')).toHaveText(/^Off/);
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
