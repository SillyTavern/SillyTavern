import { test, expect as baseExpect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * Stacks, partial profiles and the organize view in the manager, with the real way to resolve a profile.
 * Only saving and loading are stand-ins: they keep everything in memory, and loading only sets Temperature and Top P.
 */

const expect = baseExpect.configure({ timeout: 15000 });
test.describe.configure({ mode: 'default', timeout: 60000 });

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;

const detail = () => page.locator('.cpm-detail');
const dialog = () => page.locator('dialog.popup[open]').last();
const entry = name => detail().locator('.cpm-entry', { has: page.locator('.cpm-row-name', { hasText: new RegExp(`^${name}$`) }) });
const row = name => page.locator('.cpm-library .cpm-row', { hasText: name });
const onOff = name => detail().getByRole('switch', { name, exact: true });
const choices = name => detail().getByRole('radiogroup', { name });
const saved = id => page.evaluate(id => structuredClone(window.cps.find(id)), id);
const calls = () => page.evaluate(() => window.cps.calls);
/** The temperature that a reply would be written with */
const temperature = () => page.evaluate(() => Number($('#temp_openai').val()));
const changeByHand = value => page.evaluate(value => { $('#temp_openai').val(value).trigger('input'); }, value);

test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route('**/api/backends/**', route => route.fulfill({ json: { data: [] } }));
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    // A fresh account would wait behind the welcome dialog, with the app only partly started
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify({ ...JSON.parse(data.settings), firstRun: false }) } });
    });
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        const { mountProfileManager } = await import('./scripts/extensions/connection-manager/manager/drawer.js');
        const { PROFILE_SETTINGS, resolveComposition } = await import('./scripts/connection-profiles/composition.js');
        const { accountStorage } = await import('./scripts/util/AccountStorage.js');
        const { oai_settings, openai_setting_names, openai_settings } = await import('./scripts/openai.js');
        $('#main_api').val('openai').trigger('change');
        $('#chat_completion_source').val('openai').trigger('change');
        // Other tests may have left a length that differs from the settings preset
        const preset = openai_settings[openai_setting_names[oai_settings.preset_settings_openai]];
        $('#openai_max_tokens').val(preset.openai_max_tokens).trigger('input');
        $('#stream_toggle').prop('checked', true).trigger('change');

        const state = {
            profiles: [], live: {}, calls: [], fail: false, accountStorage, manager: null,
            find: (id) => state.profiles.find(profile => profile.id === id),
            resolve: (profileId, manual) => resolveComposition({ profiles: state.profiles, profileId, live: profileId === 'story' ? { ...state.live, ...manual } : manual }),
            /** Shows the result in the app, as loading a profile does */
            load: () => {
                const { fields } = state.resolve('story');
                $('#temp_openai').val(fields.temperature?.value ?? 1).trigger('input');
                $('#top_p_openai').val(fields['top-p']?.value ?? 1).trigger('input');
            },
        };
        /** Records a call, then changes something */
        const action = (name, change) => async (...args) => {
            state.calls.push([name, ...args]);
            // Long enough for a second click to arrive
            await new Promise(resolve => setTimeout(resolve, 100));
            if (state.fail) throw new Error('The stand-in refused.');
            const result = change(...args);
            state.load();
            return result;
        };
        const place = (path) => {
            const [parent, id] = path.split('/');
            const list = parent === 'live' ? state.live.stack : state.find(parent).stack;
            return { list, index: list.findIndex(link => link.id === id) };
        };
        const take = (path) => {
            const { list, index } = place(path);
            return list.splice(index, 1)[0];
        };
        const push = (target, profileId, more) => { target.stack = [...(target.stack ?? []), { id: `on-${profileId}`, profileId, ...more }]; };
        const nothing = async () => {};
        const operations = {
            list: () => state.profiles,
            getSelectedId: () => 'story',
            use: nothing, create: nothing, update: nothing, edit: nothing, remove: nothing,
            resolve: state.resolve,
            save: action('save', (profile) => {
                const id = profile.id || profile.name.toLowerCase();
                state.profiles = [...state.profiles.filter(x => x.id !== id), { ...profile, id }];
                return id;
            }),
            listDeciders: () => [],
            removeById: action('removeById', (id) => { state.profiles = state.profiles.filter(x => x.id !== id); }),
            setEnabled: action('setEnabled', (path, on) => { state.live.enabled = { ...state.live.enabled, [path]: on }; }),
            saveEnabled: action('saveEnabled', (path, on) => {
                const { list, index } = place(path);
                list[index].enabled = on;
            }),
            setChoice: action('setChoice', (path, id) => {
                state.live.choices = { ...state.live.choices, [path]: id };
                if (!id) delete state.live.choices[path];
            }),
            savePartial: action('savePartial', ({ id, stackOn, values, name, ...more }) => {
                const newId = id ?? name.toLowerCase();
                const split = (isGeneration) => Object.fromEntries(Object.entries(values).filter(([key]) => Boolean(PROFILE_SETTINGS[key]?.generation) === isGeneration));
                state.profiles = [...state.profiles.filter(x => x.id !== newId), { id: newId, name, exclude: [], ...more, ...split(false), values: split(true) }];
                if (stackOn) push(state.find(stackOn), newId);
                return newId;
            }),
            stack: action('stack', (id, stackedId) => push(state.find(id), stackedId)),
            stackForNow: action('stackForNow', (stackedId) => push(state.live, stackedId)),
            keepEntry: action('keepEntry', (path) => push(state.find('story'), take(path).profileId)),
            removeEntry: action('removeEntry', (path) => { take(path); }),
            moveEntry: action('moveEntry', (path, offset) => {
                const { list, index } = place(path);
                list.splice(index + offset, 0, ...list.splice(index, 1));
            }),
            setConnection: action('setConnection', (id, sharedId) => {
                const profile = state.find(id);
                if (sharedId) profile.connectionProfileId = sharedId;
                else delete profile.connectionProfileId;
            }),
            shareConnection: action('shareConnection', (ids) => { state.last = { type: 'connection', count: ids.length }; }),
            addVariantAsPartial: action('addVariantAsPartial', () => { state.last = { type: 'variant', count: 1 }; }),
            getLastOrganize: () => state.last,
            undoOrganize: action('undoOrganize', () => { state.last = null; }),
            assist: { destination: () => 'A made-up model', ask: async (request) => { state.calls.push(['ask', request]); return { 'question-1': 'separate', 'question-2': 'recommend' }; } },
        };
        Object.assign(window, { cps: state });
        state.manager = mountProfileManager(operations);
    });
});

test.afterAll(() => page.close());

/**
 * Opens the manager with these profiles. "story" is the selected one.
 * @param {object[]} profiles Saved profiles
 */
async function open(profiles) {
    await page.evaluate((profiles) => {
        const state = window.cps;
        Object.assign(state, { profiles, live: {}, calls: [], fail: false, last: null });
        state.load();
        state.accountStorage.removeItem('ConnectionProfiles_dismissedSuggestions');
        Object.assign(state.manager, { tab: 'stack', query: '', assistance: new Map(), leftOut: new Map() });
        void state.manager.open();
    }, profiles);
    await expect(page.locator('.cpm-live .cpm-control').first()).toBeVisible();
}

const STORY = { id: 'story', name: 'Story', mode: 'cc', api: 'openai', exclude: [] };
const CALM = { id: 'calm', name: 'Calm', mode: 'cc', exclude: [], description: 'Quiet talk', values: { temperature: 0.4, 'top-p': 0.8 } };
const WILD = { id: 'wild', name: 'Wild', mode: 'cc', exclude: [], description: 'Fights', values: { temperature: 1.4 } };
const MOOD = { id: 'mood', name: 'Mood', kind: 'adaptive', candidates: [{ profileId: 'calm', description: '' }, { profileId: 'wild', description: 'Battles' }], classes: [], fallbackProfileId: 'calm', routingInstruction: 'Which mood fits?', decisionProfileId: '' };
const on = (...ids) => ids.map(id => ({ id: `on-${id}`, profileId: id }));

test.afterEach(async () => {
    await page.evaluate(() => window.toastr.clear());
    // Escape would close the manager while a smaller dialog is still fading out
    while (await page.locator('dialog.popup[open]:not(.cpm-popup):not([closing])').count()) await page.keyboard.press('Escape');
    await page.locator('.cpm-popup .popup-button-close').first().click();
    await expect(page.locator('.cpm-popup')).toHaveCount(0);
});

test('changes in the live setup become a partial profile on top, with only the chosen settings', async () => {
    await open([STORY]);
    await changeByHand(0.4);
    await page.locator('.cpm-live').getByRole('button', { name: 'Save as partial profile' }).click();
    await expect(dialog().getByLabel('Name', { exact: true })).toBeFocused();
    await expect(dialog().getByRole('checkbox', { name: /Temperature/ })).toBeChecked();
    await dialog().getByText(/More settings/).click();
    await expect(dialog().getByRole('checkbox', { name: /Top P/ })).not.toBeChecked();
    await dialog().getByRole('checkbox', { name: /Top P/ }).check();

    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(dialog().locator('.cpm-problem')).toHaveCount(1);
    expect(await calls(), 'nothing is saved without a name').toEqual([]);

    await dialog().getByLabel('Name', { exact: true }).fill('Calm');
    await dialog().getByLabel('When to use it').fill('Quiet talk');
    await dialog().getByRole('button', { name: 'Save' }).click();

    await expect(onOff('Calm')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Put a profile on top' })).toBeFocused();
    expect(await saved('calm')).toMatchObject({ name: 'Calm', description: 'Quiet talk', values: { temperature: 0.4, 'top-p': 1 }, onlyFor: [] });
    expect(await saved('story')).toEqual({ ...STORY, stack: [{ id: 'on-calm', profileId: 'calm' }] });
    await expect(page.locator('.cpm-library .cpm-group-title')).toHaveText([/Profiles\s*1/, /Partial profiles\s*1/]);
    await expect(row('Calm')).toContainText('Temperature: 0.4 · Top P: 1');
    await expect(entry('Changed by hand'), 'the change comes from the profile now').toHaveCount(0);
});

test('the highest profile wins, can be moved, and the one below shows again when it is off', async () => {
    await open([{ ...STORY, stack: on('calm', 'wild') }, CALM, WILD]);
    await expect(detail().locator('.cpm-stack .cpm-row-name')).toHaveText(['Wild', 'Calm', 'Own settings']);
    await expect(entry('Calm')).toContainText('1 of 2 active');
    expect(await temperature()).toBe(1.4);

    await onOff('Wild').click();
    await expect(onOff('Wild')).not.toBeChecked();
    await expect(onOff('Wild'), 'the keyboard stays where it was').toBeFocused();
    expect(await temperature()).toBe(0.4);
    expect((await saved('story')).stack, 'only for now').toEqual(on('calm', 'wild'));
    await page.getByRole('button', { name: 'Save that "Wild" is off when the profile is loaded' }).click();
    await expect(page.getByRole('button', { name: /Save that/ })).toHaveCount(0);
    expect((await saved('story')).stack[1]).toEqual({ id: 'on-wild', profileId: 'wild', enabled: false });

    await onOff('Wild').click();
    await page.getByRole('button', { name: 'Move "Calm" higher' }).click();
    await expect(detail().locator('.cpm-stack .cpm-row-name')).toHaveText(['Calm', 'Wild', 'Own settings']);
    await expect(entry('Wild')).toContainText('Overridden');
    await expect.poll(temperature).toBe(0.4);

    await page.getByRole('tab', { name: 'Settings' }).click();
    const value = detail().locator('.cpm-value', { hasText: 'Temperature' });
    await expect(value).toContainText('From: Calm');
    await expect(value).toContainText('Instead of 1.4 from: Wild');
});

test('a profile is turned on once with a double click, and goes back if that fails', async () => {
    await open([{ ...STORY, stack: [{ ...on('calm')[0], enabled: false }] }, CALM]);
    await onOff('Calm').evaluate((/** @type {HTMLElement} */ element) => { element.click(); element.click(); });
    await expect(onOff('Calm')).toBeChecked();
    expect(await calls()).toEqual([['setEnabled', 'story/on-calm', true]]);
    await page.evaluate(() => { window.cps.fail = true; });
    await onOff('Calm').click();
    await expect(page.locator('.toast-error')).toContainText('The stand-in refused.');
    await expect(onOff('Calm')).toBeChecked();
});

test('a profile can be on top only for now, and be kept later', async () => {
    await open([STORY, CALM, { ...WILD, onlyFor: ['other'] }, { ...STORY, id: 'other', name: 'Other' }]);
    await page.getByRole('button', { name: 'Put a profile on top' }).click();
    await expect(dialog().locator('.cpm-row:visible .cpm-row-name'), 'others are one step away').toHaveText(['Calm']);
    await dialog().getByText('More profiles: 2').click();
    await expect(dialog().locator('.cpm-row:visible .cpm-row-name')).toHaveText(['Calm', 'Other', 'Wild']);
    await dialog().getByRole('checkbox', { name: /Only for now/ }).check();
    await dialog().locator('.cpm-row', { hasText: 'Calm' }).click();

    await expect(entry('Calm')).toContainText('Only for now');
    expect(await saved('story')).toEqual(STORY);
    expect(await temperature()).toBe(0.4);
    await page.getByRole('button', { name: 'Keep "Calm" in the saved stack' }).click();
    await expect(entry('Calm')).not.toContainText('Only for now');
    expect((await saved('story')).stack).toEqual(on('calm'));
    await page.getByRole('button', { name: 'Take "Calm" out of the stack' }).click();
    await expect(entry('Calm')).toHaveCount(0);
    expect((await saved('calm')), 'the profile itself stays').toEqual(CALM);
    await expect.poll(temperature).toBe(1);
});

test('a partial profile can be used from its own page, edited, and limited to one profile', async () => {
    await open([STORY, CALM]);
    await row('Calm').click();
    await page.getByRole('button', { name: 'Edit this profile' }).click();
    await expect(dialog().getByLabel('Name', { exact: true })).toHaveValue('Calm');
    await dialog().getByRole('checkbox', { name: /Top P/ }).uncheck();
    await dialog().getByRole('button', { name: 'Use current: 1' }).first().click();
    await dialog().getByLabel('Offer it').selectOption('Only for Story');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => saved('calm')).toMatchObject({ id: 'calm', values: { temperature: 1 }, onlyFor: ['story'] });

    await page.getByRole('button', { name: 'Use on top for now' }).click();
    await expect(page.locator('.cpm-name')).toHaveText('Story');
    await expect(entry('Calm')).toContainText('Only for now');
    expect(await calls()).toContainEqual(['stackForNow', 'calm']);
});

test('an adaptive profile chooses between partial profiles, and a choice by hand replaces the decision', async () => {
    await open([STORY, CALM, { ...WILD, description: undefined }]);
    await page.getByRole('button', { name: 'New adaptive profile' }).click();
    await dialog().getByLabel('Name', { exact: true }).fill('Mood');
    await expect(dialog().getByRole('checkbox', { name: /Story/ })).toBeVisible();
    await dialog().getByLabel('It chooses').selectOption('Which settings go on top');
    await expect(dialog().getByRole('checkbox')).toHaveCount(2);
    await dialog().getByRole('checkbox', { name: /Calm/ }).check();
    await dialog().getByRole('checkbox', { name: /Wild/ }).check();
    await dialog().getByLabel('Without a decision').selectOption('Use Calm');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(dialog().locator('.cpm-problem')).toContainText('"Wild" has no description');
    await dialog().getByLabel('When to use it here').last().fill('Fights');
    await dialog().getByRole('button', { name: 'Save' }).click();

    await expect(page.locator('.cpm-name')).toHaveText('Mood');
    await expect(detail()).toContainText('It works on top of another profile');
    await page.getByRole('button', { name: 'Add to "Story"' }).click();
    await expect(choices('Mood').getByRole('radio')).toHaveCount(3);
    await expect(choices('Mood').getByRole('radio', { name: 'Decide for each reply' })).toBeChecked();
    await expect(choices('Mood')).toContainText('When: Quiet talk');
    await expect.poll(temperature).toBe(0.4);

    const wild = choices('Mood').getByRole('radio', { name: 'Wild' });
    await wild.click();
    await expect(wild).toBeChecked();
    await expect(wild).toBeFocused();
    await expect.poll(temperature).toBe(1.4);
});

test('the drawer has the stack of the selected profile', async () => {
    await open([{ ...STORY, stack: on('wild', 'mood') }, CALM, WILD, MOOD]);
    await page.evaluate(async () => {
        const { eventSource, event_types } = SillyTavern.getContext();
        await eventSource.emit(event_types.SETTINGS_UPDATED);
    });
    const quick = page.locator('#connection_profile_quick');
    await expect(quick.locator('.cpm-pill')).toHaveText(['Mood', 'Wild']);
    const select = quick.getByLabel('Mood', { exact: true }).and(quick.locator('select'));
    await expect(select.locator('option')).toHaveText(['Decide for each reply', 'Calm', 'Wild']);
    await select.evaluate((/** @type {HTMLSelectElement} */ element) => { element.value = 'wild'; element.dispatchEvent(new Event('change')); });
    await expect.poll(temperature).toBe(1.4);
    await expect(select.locator('option:checked')).toHaveText('Wild');
    await quick.getByRole('switch', { name: 'Mood', includeHidden: true }).evaluate((/** @type {HTMLElement} */ element) => element.click());
    await expect(select).toHaveCount(0);
    expect(await calls()).toEqual([['setChoice', 'story/on-mood', 'wild'], ['setEnabled', 'story/on-mood', false]]);
});

test('a profile can use the connection of another one, and what is gone is named', async () => {
    const server = { ...STORY, id: 'server', name: 'Home server', model: 'gpt-4o', stack: on('calm') };
    await open([{ ...STORY, stack: on('gone') }, server, CALM]);
    await expect(entry('Missing profile')).toContainText('Missing');
    await page.getByRole('button', { name: 'Use the connection of another profile' }).click();
    await expect(dialog().locator('.cpm-row-name')).toHaveText(['Home server']);
    await dialog().locator('.cpm-row').click();
    await expect(entry('Connection of "Home server"')).toContainText('Model: gpt-4o');
    await expect(entry('Calm'), 'the stack of the other profile stays there').toHaveCount(0);
    await row('Home server').click();
    await page.getByRole('tab', { name: 'Usage' }).click();
    await expect(page.locator('.cpm-usage')).toContainText('Uses its connection');
    await row('Story').click();
    await page.getByRole('tab', { name: 'Stack' }).click();
    await page.getByRole('button', { name: 'Give this profile its own copy of the connection' }).click();
    await expect(entry('Connection of "Home server"')).toHaveCount(0);
});

test('a name is never read as markup', async () => {
    await open([{ ...STORY, stack: on('calm', 'mood') }, { ...CALM, name: '<img src=x>' }, WILD, { ...MOOD, name: '<img src=y>' }]);
    await expect(onOff('<img src=x>')).toBeVisible();
    await expect(page.locator('.cpm img')).toHaveCount(0);
});

test('on a phone, the stack fits and keeps its names readable', async () => {
    await open([{ ...STORY, stack: on('calm', 'mood') }, CALM, WILD, MOOD]);
    await page.setViewportSize({ width: 390, height: 844 });
    try {
        await page.getByRole('button', { name: 'Profile', exact: true }).click();
        const card = detail().locator('.cpm-stack');
        await expect(card).toBeVisible();
        expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= innerWidth)).toBe(true);
        expect(await card.locator('.cpm-row-name').evaluateAll(names => names.every(name => name.scrollWidth <= name.clientWidth))).toBe(true);
    } finally {
        await page.setViewportSize({ width: 1440, height: 900 });
    }
});

const LOCAL = { id: 'a', name: 'Campaign', mode: 'tc', api: 'koboldcpp', 'api-url': 'http://localhost:5001', model: 'qwen-14b', preset: 'Default', exclude: [] };
const SIMILAR = [STORY, LOCAL, { ...LOCAL, id: 'b', name: 'Slow burn', preset: 'Slow' }, { ...LOCAL, id: 'c', name: 'Other key', 'secret-id': 'other' }];

test('organizing leaves out what the user takes out, and can be undone', async () => {
    await open(SIMILAR);
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    const card = page.locator('.cpm-suggestion', { hasText: 'use the same connection' });
    await expect(card).toContainText('Similar profiles that stay separate: 1');
    await card.getByRole('checkbox').first().uncheck();
    await expect(card.getByRole('button', { name: /^Share between 1/ })).toBeDisabled();
    await card.getByRole('checkbox').first().check();
    await card.getByRole('button', { name: 'Share between 2 profiles' }).click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    expect(await calls()).toEqual([['shareConnection', ['a', 'b']], ['undoOrganize']]);
});

test('a dismissed suggestion stays away', async () => {
    await open(SIMILAR);
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    const cards = page.locator('.cpm-suggestion');
    const before = await cards.count();
    await cards.first().getByRole('button', { name: 'Keep them independent' }).click();
    await expect(cards).toHaveCount(before - 1);
    expect(await calls()).toEqual([]);
});

test('a model gets nothing without permission, then exactly what was shown, and only sorts', async () => {
    await open(SIMILAR);
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    const confirm = page.locator('.popup', { has: page.locator('.cpm-preview') });
    await page.getByRole('button', { name: 'Let a model sort these' }).click();
    await expect(confirm).toContainText('A made-up model');
    await confirm.locator('.popup-button-cancel').click();
    expect(await calls()).toEqual([]);

    const before = await page.locator('.cpm-suggestion .cpm-section-title').allTextContents();
    await page.getByRole('button', { name: 'Let a model sort these' }).click();
    const shown = JSON.parse(await confirm.locator('.cpm-preview').textContent());
    await confirm.locator('.popup-button-ok').click();
    await expect(page.locator('.cpm-suggestion .cpm-chip')).toHaveText(['Model: belong together', 'Model: keep separate']);
    expect(await page.locator('.cpm-suggestion .cpm-section-title').allTextContents()).toEqual(before.reverse());
    expect(await calls()).toEqual([['ask', shown]]);
});
