import { test, expect as baseExpect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/** Groups in the manager, with the real way to resolve a profile. Only saving is a stand-in that keeps everything in memory. */

const expect = baseExpect.configure({ timeout: 15000 });
test.describe.configure({ mode: 'default', timeout: 60000 });

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;

const dialog = () => page.locator('dialog.popup[open]').last();
const group = name => page.locator('.cpm-detail').getByRole('radiogroup', { name });
const savedGroups = () => page.evaluate(() => structuredClone(window.cpg.profiles[0].groups ?? []));
const temperature = () => page.evaluate(() => window.cpg.operations.resolve('story', window.cpg.live).fields.temperature?.value);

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
        const { resolveComposition } = await import('./scripts/connection-profiles/composition.js');
        const state = { profiles: [], live: {}, operations: null, manager: null };
        const find = (id) => state.profiles.find(profile => profile.id === id);
        const nothing = async () => {};
        state.operations = {
            list: () => state.profiles,
            getSelectedId: () => 'story',
            use: nothing, create: nothing, update: nothing, edit: nothing, remove: nothing,
            resolve: (profileId, live) => resolveComposition({ profiles: state.profiles, profileId, live: { ...live, ...state.live } }),
            setEnabled: nothing, saveSwitch: nothing, include: nothing,
            setChoice: async (path, id) => {
                const choices = { ...state.live.choices, [path]: id };
                if (!id) delete choices[path];
                state.live = { choices };
            },
            saveGroup: async (id, saved) => { find(id).groups = [...(find(id).groups ?? []).filter(x => x.id !== saved.id), saved]; },
            removeGroup: async (id, groupId) => { find(id).groups = find(id).groups.filter(x => x.id !== groupId); },
        };
        Object.assign(window, { cpg: state });
        state.manager = mountProfileManager(state.operations);
    });
});

test.afterAll(() => page.close());

test.beforeEach(async () => {
    await page.evaluate(() => {
        const sampler = (id, name, value) => ({ id, name, values: { temperature: value } });
        Object.assign(window.cpg, {
            live: {},
            profiles: [
                { id: 'story', name: 'Story', mode: 'cc', api: 'openai', exclude: [], includes: [{ id: 'link', profileId: 'prose' }], switches: [sampler('calm', 'Calm', 0.4), sampler('wild', 'Wild', 1.4), sampler('odd', 'Odd', 2)] },
                {
                    id: 'prose', name: 'Prose', mode: 'cc', exclude: [], description: 'Long scenes', switches: [sampler('s', 'Short', 0.1), sampler('l', 'Long', 0.2)],
                    groups: [{ id: 'length', name: 'Length', options: [{ entryId: 's' }, { entryId: 'l' }], defaultId: 'l' }],
                },
            ],
        });
        Object.assign(window.cpg.manager, { tab: 'stack', query: '' });
        void window.cpg.manager.open();
    });
    await expect(page.locator('.cpm-live .cpm-control').first()).toBeVisible();
});

test.afterEach(async () => {
    while (await page.locator('dialog.popup[open]:not(.cpm-popup)').count()) await page.keyboard.press('Escape');
    await page.locator('.cpm-popup .popup-button-close').first().click();
    await expect(page.locator('.cpm-popup')).toHaveCount(0);
});

/** Creates the group "Mood" with two samplers, for a decision model */
async function createMood() {
    await page.getByRole('button', { name: 'New group' }).click();
    await expect(dialog().getByLabel('Name', { exact: true })).toBeFocused();
    await dialog().getByLabel('Name', { exact: true }).fill('Mood');
    await dialog().getByRole('checkbox', { name: 'Let a decision model choose' }).check();
    await dialog().getByLabel('Instruction').fill('Which mood fits the scene?');
    await dialog().getByRole('checkbox', { name: /Calm/ }).check();
    await dialog().getByLabel('When to use it').fill('Quiet talk');
    await dialog().getByRole('checkbox', { name: /Wild/ }).check();
    await dialog().getByLabel('Without a decision').selectOption('Calm');
}

test('a group for a decision model is created, and what is missing is named first', async () => {
    await createMood();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(dialog().locator('.cpm-problem')).toHaveText('The decision model needs to know when to use each option.');
    await dialog().getByLabel('When to use it').last().fill('Fights');
    await dialog().getByRole('button', { name: 'Save' }).click();

    await expect(group('Mood').getByRole('radio')).toHaveCount(3);
    await expect(group('Mood').getByRole('radio', { name: 'Decide for each reply' })).toBeChecked();
    await expect(group('Mood')).toContainText('When: Quiet talk');
    await expect(page.getByRole('button', { name: 'New group' })).toBeFocused();
    expect(await savedGroups()).toEqual([{
        id: expect.any(String), name: 'Mood', byDecision: true, isOptional: false, instruction: 'Which mood fits the scene?', defaultId: 'calm',
        options: [{ entryId: 'calm', description: 'Quiet talk' }, { entryId: 'wild', description: 'Fights' }],
    }]);
    // Only the switch outside of the group can still be turned on by itself
    await expect(page.locator('.cpm-detail').getByRole('switch')).toHaveCount(1);
});

test('a choice by hand replaces the decision until it is given back, in the window and in the drawer', async () => {
    await createMood();
    await dialog().getByLabel('When to use it').last().fill('Fights');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect.poll(temperature).toBe(0.4);

    await group('Mood').getByRole('radio', { name: 'Wild' }).click();
    await expect(group('Mood').getByRole('radio', { name: 'Wild' })).toBeChecked();
    await expect(group('Mood').getByRole('radio', { name: 'Wild' })).toBeFocused();
    await expect.poll(temperature).toBe(1.4);

    await page.evaluate(async () => {
        const { eventSource, event_types } = SillyTavern.getContext();
        await eventSource.emit(event_types.SETTINGS_UPDATED);
    });
    const quick = page.locator('#connection_profile_quick .cpm-quick-row', { hasText: 'Mood' }).locator('select');
    await expect(quick.locator('option')).toHaveText(['Decide for each reply', 'Calm', 'Wild']);
    await expect(quick.locator('option:checked')).toHaveText('Wild');
    await quick.evaluate((/** @type {HTMLSelectElement} */ select) => { select.value = ''; select.dispatchEvent(new Event('change')); });
    await expect.poll(temperature).toBe(0.4);
});

test('a group of an included profile can be used here, and is edited where it belongs', async () => {
    await expect(group('Length')).toContainText('Belongs to "Prose"');
    await expect(group('Length').getByRole('button')).toHaveCount(0);
    await group('Length').getByRole('radio', { name: 'Short' }).click();
    await expect(group('Length').getByRole('radio', { name: 'Short' })).toBeChecked();
    await expect.poll(temperature).toBe(0.1);
});

test('a group is deleted without its switches, and a name is never read as markup', async () => {
    await page.getByRole('button', { name: 'New group' }).click();
    await dialog().getByLabel('Name', { exact: true }).fill('<img src=x>');
    await dialog().getByRole('checkbox', { name: /Calm/ }).check();
    await dialog().getByRole('checkbox', { name: /Prose/ }).check();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.cpm-detail img')).toHaveCount(0);
    await page.getByRole('button', { name: 'Delete the group "<img src=x>"' }).click();
    await dialog().getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('.cpm-detail').getByRole('switch')).toHaveCount(3);
    expect(await savedGroups()).toEqual([]);
});

test('on a phone, the group fits and keeps its names readable', async () => {
    await createMood();
    await dialog().getByLabel('When to use it').last().fill('Fights');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    try {
        const card = group('Mood');
        await expect(card).toBeVisible();
        expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= innerWidth)).toBe(true);
        expect(await card.locator('.cpm-row-name').evaluateAll(names => names.every(name => name.scrollWidth <= name.clientWidth))).toBe(true);
    } finally {
        await page.setViewportSize({ width: 1440, height: 900 });
    }
});
