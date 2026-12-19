import { test, expect as baseExpect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/** Stacks, partial profiles and shared connections as the app really saves them: on the server, and read again after a reload. */

const expect = baseExpect.configure({ timeout: 15000 });
test.describe.configure({ mode: 'serial', timeout: 90000 });

const STORY = { id: 'save-story', name: 'Save Story', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [], 'x-extension': { kept: true } };
const TWIN = { ...STORY, id: 'save-twin', name: 'Save Twin' };
const SIMILAR = { ...STORY, id: 'save-similar', name: 'Save Similar', model: 'gpt-4o-mini' };

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;
/** @type {any} Profiles that were there before */
let original;
/** @type {{reply: string, temperature: string}} Settings that were there before, and that tests change by hand */
let originalSettings;

const detail = () => page.locator('.cpm-detail');
const dialog = () => page.locator('dialog.popup[open]').last();
const row = name => page.locator('.cpm-library .cpm-row', { has: page.locator('.cpm-row-name', { hasText: new RegExp(`^${name}$`) }) });
const getSaved = () => page.evaluate(() => structuredClone(SillyTavern.getContext().extensionSettings.connectionManager.profiles));
const getByName = async name => (await getSaved()).find(x => x.name === name);

async function openManager() {
    await page.evaluate(async () => {
        const { mountProfileManager } = await import('./scripts/extensions/connection-manager/manager/drawer.js');
        window.cpmSaving = mountProfileManager();
        void window.cpmSaving.open();
    });
    await expect(page.locator('.cpm-library .cpm-row').first()).toBeVisible();
}

/** Saves to the server and loads the app again, so that nothing in memory is left */
async function reload() {
    await page.evaluate(async () => { await (await import('./script.js')).saveSettings(); });
    await testSetup.awaitST({ page });
    await openManager();
}

/** @param {object[]} profiles The only saved profiles */
async function setProfiles(profiles) {
    await page.evaluate(profiles => {
        const manager = SillyTavern.getContext().extensionSettings.connectionManager;
        Object.assign(manager, { profiles, selectedProfile: null });
    }, profiles);
    await reload();
}

test.beforeAll(async ({ browser }) => {
    test.setTimeout(150000);
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route('**/api/backends/**', route => route.fulfill({ json: { data: [] } }));
    // A fresh account would wait behind the welcome dialog, with the app only partly started, and has another API selected
    let isFirstLoad = true;
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify({ ...JSON.parse(data.settings), firstRun: false, ...(isFirstLoad ? { main_api: 'openai' } : {}) }) } });
    });
    await testSetup.awaitST({ page });
    isFirstLoad = false;
    original = await getSaved();
    originalSettings = await page.evaluate(() => ({ reply: String($('#start_reply_with').val()), temperature: String($('#temp_openai').val()) }));
    await setProfiles([STORY, TWIN, SIMILAR]);
});

test.afterAll(async () => {
    // Does not open the manager again: without any profile from before, it has no rows to wait for
    await page.evaluate(async ([profiles, { reply, temperature }]) => {
        const manager = SillyTavern.getContext().extensionSettings.connectionManager;
        Object.assign(manager, { profiles, selectedProfile: null });
        for (const key of ['liveLayers', 'replacedSettings', 'lastOrganize']) delete manager[key];
        $('#start_reply_with').val(reply).trigger('input');
        $('#temp_openai').val(temperature).trigger('input');
        await (await import('./script.js')).saveSettings();
    }, [original, originalSettings]);
    await page.close();
});

test('a partial profile and its place in the stack survive a reload, and the rest of the profile is untouched', async () => {
    await row('Save Story').click();
    await page.evaluate(() => { $('#temp_openai').val(0.4).trigger('input'); });
    await page.locator('.cpm-live').getByRole('button', { name: 'Save as partial profile' }).click();
    await dialog().getByLabel('Name', { exact: true }).fill('Save Calm');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(row('Save Calm')).toBeVisible();
    await expect(page.locator('#connection_profiles option', { hasText: 'Save Calm' }), 'the drawer knows it too').toHaveCount(1);
    await reload();
    const calm = await getByName('Save Calm');
    expect(calm.values.temperature).toBe(0.4);
    expect(calm).not.toHaveProperty('api');
    expect((await getByName('Save Story'))['x-extension']).toEqual({ kept: true });
    await expect(row('Save Calm')).toContainText('Temperature: 0.4');
});

test('a profile is put on top, turned off and taken out again, and each step survives a reload', async () => {
    const calm = await getByName('Save Calm');
    const operations = (name, ...args) => page.evaluate(async ([name, args]) => {
        const { drawerOperations } = await import('./scripts/extensions/connection-manager/manager/operations.js');
        await drawerOperations[name](...args);
    }, [name, args]);
    await operations('stack', STORY.id, calm.id);
    await reload();
    const [link] = (await getByName('Save Story')).stack;
    expect(link.profileId).toBe(calm.id);
    await row('Save Story').click();
    await expect(detail().locator('.cpm-stack')).toContainText('Save Calm');

    await operations('saveEnabled', `${STORY.id}/${link.id}`, false);
    await reload();
    expect((await getByName('Save Story')).stack[0].enabled).toBe(false);

    await operations('removeEntry', `${STORY.id}/${link.id}`);
    await reload();
    expect(await getByName('Save Story')).toEqual(STORY);
    expect(await getByName('Save Calm')).toEqual(calm);
});

test('sharing a connection can be taken back, also after a reload, and leaves every profile as it was', async () => {
    const before = await getSaved();
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    await page.getByRole('button', { name: /^Share between/ }).first().click();
    await expect.poll(async () => (await getSaved()).filter(x => x.connectionProfileId).length).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    await reload();
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(getSaved).toEqual(before);
    await reload();
    expect(await getSaved()).toEqual(before);
});

test('a stacked profile of the selected profile is turned on and off in the manager', async () => {
    const calm = await getByName('Save Calm');
    await setProfiles([{ ...STORY, stack: [{ id: 'on-calm', profileId: calm.id }] }, calm]);
    await page.evaluate(() => { $('#temp_openai').val(0.9).trigger('input'); });
    await page.evaluate(async id => {
        const { drawerOperations } = await import('./scripts/extensions/connection-manager/manager/operations.js');
        await drawerOperations.use(id);
    }, STORY.id);
    await expect(page.locator('#temp_openai')).toHaveValue('0.4');
    await row('Save Story').click();
    await detail().getByRole('switch', { name: 'Save Calm' }).click();
    await expect(page.locator('#temp_openai'), 'the value from before is back').toHaveValue('0.9');
    await detail().getByRole('switch', { name: 'Save Calm' }).click();
    await expect(page.locator('#temp_openai')).toHaveValue('0.4');
});

test('what is on top only for now is still there after a reload, together with its values', async () => {
    const calm = await getByName('Save Calm');
    await setProfiles([STORY, calm]);
    await page.evaluate(async ([storyId, calmId]) => {
        const { drawerOperations } = await import('./scripts/extensions/connection-manager/manager/operations.js');
        await drawerOperations.use(storyId);
        $('#temp_openai').val(1).trigger('input');
        await drawerOperations.stackForNow(calmId);
    }, [STORY.id, calm.id]);
    await reload();
    await expect(page.locator('#temp_openai')).toHaveValue('0.4');
    await expect(detail().getByRole('switch', { name: 'Save Calm' })).toBeChecked();
    await expect(detail(), 'it is no manual change').toContainText('The current setup matches this profile.');
    expect(await getByName('Save Story')).toEqual(STORY);
});

test.describe('what a profile on top replaced comes back after a reload', () => {
    const REPLY = { id: 'save-reply', name: 'Save Reply', mode: 'cc', 'start-reply-with': 'Hm,', values: { temperature: 0.3 }, exclude: ['api', 'model', 'preset'] };
    const CLAUDE = { id: 'save-claude', name: 'Save Claude', mode: 'cc', api: 'claude', model: 'claude-sonnet-4-5', exclude: ['preset'] };
    const LOCAL = { id: 'save-local', name: 'Save Local', mode: 'tc', api: 'llamacpp', 'api-url': 'http://127.0.0.1:1', exclude: ['preset', 'model'] };
    const reply = () => page.locator('#start_reply_with');
    const operate = (name, ...args) => page.evaluate(async ([name, args]) => {
        const { drawerOperations } = await import('./scripts/extensions/connection-manager/manager/operations.js');
        await drawerOperations[name](...args);
    }, [name, args]);
    const getReplaced = () => page.evaluate(() => structuredClone(SillyTavern.getContext().extensionSettings.connectionManager.replacedSettings ?? null));
    const setByHand = (text, temperature) => page.evaluate(([text, temperature]) => {
        $('#start_reply_with').val(text).trigger('input');
        $('#temp_openai').val(temperature).trigger('input');
    }, [text, temperature]);
    const getConnection = () => page.evaluate(async () => {
        const { main_api } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        return { main_api, source: oai_settings.chat_completion_source, model: oai_settings.openai_model };
    });
    const getLivePath = () => page.evaluate(async () => `live/${(await import('./scripts/connection-profiles/composition-store.js')).getLiveLayers().stack[0].id}`);
    const getSavedPath = async () => `${STORY.id}/${(await getByName(STORY.name)).stack[0].id}`;

    for (const { name, add, getPath } of [
        { name: 'on top for now', add: () => operate('stackForNow', REPLY.id), getPath: getLivePath },
        { name: 'saved in the stack', add: () => operate('stack', STORY.id, REPLY.id), getPath: getSavedPath },
    ]) {
        test(`a profile ${name}`, async () => {
            await setProfiles([STORY, REPLY]);
            await operate('use', STORY.id);
            await setByHand('Mine:', 0.8);
            await add();
            await expect(reply()).toHaveValue('Hm,');
            await reload();
            await expect(reply()).toHaveValue('Hm,');
            await operate('setEnabled', await getPath(), false);
            await expect(reply()).toHaveValue('Mine:');
            await expect(page.locator('#temp_openai')).toHaveValue('0.8');
            expect(await getReplaced(), 'nothing is kept without a need').toBeNull();
        });
    }

    for (const layer of [CLAUDE, LOCAL]) {
        test(`a whole connection, replaced by ${layer.api}`, async () => {
            await setProfiles([STORY, layer]);
            await operate('use', STORY.id);
            await operate('use', null);
            const before = await getConnection();
            await operate('stackForNow', layer.id);
            const during = await getConnection();
            expect(during).not.toEqual(before);
            await reload();
            expect(await getConnection()).toEqual(during);
            await operate('setEnabled', await getLivePath(), false);
            expect(await getConnection()).toEqual(before);
            expect(await getReplaced()).toBeNull();
        });
    }

    test('but not over a newer change by hand', async () => {
        await setProfiles([STORY, REPLY]);
        await operate('use', STORY.id);
        await setByHand('Mine:', 0.8);
        await operate('stackForNow', REPLY.id);
        await reload();
        await setByHand('Newer:', 0.5);
        await operate('setEnabled', await getLivePath(), false);
        await expect(reply()).toHaveValue('Newer:');
        await expect(page.locator('#temp_openai')).toHaveValue('0.5');
    });

    test('also when another profile is loaded then', async () => {
        await setProfiles([STORY, TWIN, REPLY]);
        await operate('use', STORY.id);
        await setByHand('Mine:', 0.8);
        await operate('stackForNow', REPLY.id);
        await reload();
        await operate('use', TWIN.id);
        await expect(reply()).toHaveValue('Mine:');
        await expect(page.locator('#temp_openai')).toHaveValue('0.8');
        expect(await getReplaced()).toBeNull();
    });
});
