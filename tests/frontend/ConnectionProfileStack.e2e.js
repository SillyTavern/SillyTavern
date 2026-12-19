import { test, expect as baseExpect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * The stack, switch and organize views against a stand-in for the profile core. The stand-in returns fixed
 * answers and records calls. It does not resolve profiles, so these tests say nothing about a real result.
 */

const expect = baseExpect.configure({ timeout: 15000 });
test.describe.configure({ mode: 'default', timeout: 60000 });

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;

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
        const { accountStorage } = await import('./scripts/util/AccountStorage.js');
        const { oai_settings } = await import('./scripts/openai.js');

        const local = (id, name, more) => ({ id, name, mode: 'tc', api: 'koboldcpp', 'api-url': 'http://localhost:5001', model: 'qwen-14b', preset: 'Default', exclude: [], ...more });
        const profiles = [local('a', 'Campaign'), local('b', 'Slow burn', { preset: 'Slow' }), local('c', 'Other key', { 'secret-id': 'other' }), { id: 'd', name: 'Shared style', mode: 'cc', 'start-reply-with': 'So', exclude: [] }];
        const entry = (path, kind, name, more) => ({ path, kind, name, status: 'active', active: 1, total: 1, values: {}, issues: [], children: [], ...more });
        const createState = () => ({
            calls: [], fail: false, answer: { 'question-1': 'separate', 'question-2': 'recommend' },
            switches: [
                entry('a/s1', 'switch', 'Think more', { switchId: 's1', profileId: 'a', values: { 'reasoning-effort': 'high' } }),
                entry('a/s2', 'switch', 'No streaming', { switchId: 's2', profileId: 'a', values: { streaming: false }, status: 'disabled', active: 0 }),
            ],
        });
        const double = { state: createState() };
        const record = (name) => async (...args) => {
            double.state.calls.push([name, ...args]);
            // Long enough for a second click to arrive
            await new Promise(resolve => setTimeout(resolve, 150));
            if (double.state.fail) throw new Error('The stand-in refused.');
            return async () => { double.state.calls.push([`undo ${name}`]); };
        };
        const style = (path) => entry(path, 'include', 'Shared style', { profileId: 'd', values: { 'start-reply-with': 'So' }, status: 'overridden', active: 0 });
        const operations = {
            list: () => profiles,
            getSelectedId: () => 'a',
            use: record('use'), create: () => {}, update: () => {}, edit: () => {}, remove: () => {},
            resolve: () => ({
                entries: [
                    entry('a', 'profile', 'Campaign', {
                        profileId: 'a', values: { model: 'qwen-14b' }, status: 'partial', active: 6, total: 8,
                        children: [
                            entry('a/b', 'include', 'Slow burn', { profileId: 'b', values: { preset: 'Slow' }, children: [style('a/b/d')] }),
                            style('a/d'),
                            entry('a/x', 'include', 'Deleted profile', { profileId: 'x', status: 'missing', active: 0, issues: [{ code: 'profile_missing', message: 'This profile was deleted.' }] }),
                            ...double.state.switches,
                        ],
                    }),
                ],
                fields: {}, groups: [],
            }),
            setEnabled: async (path, on) => {
                await record('setEnabled')(path, on);
                double.state.switches.find(x => x.path === path).status = on ? 'active' : 'disabled';
            },
            saveSwitch: record('saveSwitch'), include: record('include'), addOverlay: record('addOverlay'), removeEntry: record('removeEntry'), moveEntry: record('moveEntry'),
            shareConnection: record('shareConnection'), addVariantAsSwitch: record('addVariantAsSwitch'),
            assist: { destination: () => 'A made-up model', ask: async (request) => { double.state.calls.push(['ask', request]); return double.state.answer; } },
        };
        Object.assign(window, { cpm: { double, createState, accountStorage, oai_settings, window: mountProfileManager(operations) } });
    });
});

test.afterAll(() => page.close());

test.beforeEach(async () => {
    await page.evaluate(() => {
        window.cpm.double.state = window.cpm.createState();
        window.cpm.accountStorage.removeItem('ConnectionProfiles_dismissedSuggestions');
        Object.assign(window.cpm.window, { tab: 'stack', query: '', undoOrganize: null, assistance: new Map(), leftOut: new Map() });
        void window.cpm.window.open();
    });
    await expect(page.locator('.cpm-live .cpm-control').first()).toBeVisible();
});

test.afterEach(async () => {
    await page.locator('.cpm-popup .popup-button-close').first().click();
    await expect(page.locator('.cpm-popup')).toHaveCount(0);
});

const calls = () => page.evaluate(() => window.cpm.double.state.calls);

test('every entry says in words what it contributes', async () => {
    await expect(page.locator('.cpm-detail .cpm-entry-status')).toHaveText(['Active', 'Overridden', 'Overridden', 'Missing', '6 of 8 active']);
    await expect(page.locator('.cpm-detail .cpm-entry', { hasText: 'Deleted profile' })).toContainText('This profile was deleted.');
    await expect(page.locator('.cpm-detail .cpm-row-name', { hasText: 'Shared style' })).toHaveCount(2);
});

test('a switch is turned on once, even with a double click', async () => {
    const box = page.getByRole('switch', { name: 'No streaming' }).first();
    await box.evaluate(element => { element.click(); element.click(); });
    await expect(page.locator('.cpm-detail').getByRole('switch', { name: 'No streaming' })).toBeChecked();
    expect(await calls()).toEqual([['setEnabled', 'a/s2', true]]);
});

test('the keyboard stays on a switch after it was toggled', async () => {
    const box = page.locator('.cpm-detail').getByRole('switch', { name: 'No streaming' });
    await box.focus();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
    await expect(box).toBeFocused();
});

test('a switch that fails goes back to what is in effect', async () => {
    await page.evaluate(() => { window.cpm.double.state.fail = true; });
    await page.locator('.cpm-detail').getByRole('switch', { name: 'Think more' }).click();
    await expect(page.locator('.toast-error')).toContainText('The stand-in refused.');
    await expect(page.locator('.cpm-detail').getByRole('switch', { name: 'Think more' })).toBeChecked();
    await page.evaluate(() => window.toastr.clear());
});

test('changes in the live setup become a switch that is off for future loads', async () => {
    await page.evaluate(() => {
        $('#main_api').val('openai').trigger('change');
        $('#temp_openai').val(0.5).trigger('input');
    });
    await page.locator('.cpm-live').getByRole('button', { name: 'Make this a switch' }).click();
    const dialog = page.locator('.popup', { has: page.locator('.cpm-dialog') });
    await expect(dialog.getByRole('checkbox', { name: 'On when the profile is loaded' })).not.toBeChecked();
    for (const box of await dialog.locator('input[name="setting"]:not([value="temperature"])').all()) await box.uncheck();

    await dialog.locator('.popup-button-ok').click();
    await expect(page.locator('.toast-warning')).toContainText('Enter a name');
    expect(await calls()).toEqual([]);

    await dialog.locator('.popup-input').fill(' Calm <i>writer</i> ');
    await dialog.locator('.popup-button-ok').click();
    await expect.poll(calls).toEqual([['saveSwitch', 'a', { name: 'Calm <i>writer</i>', values: { temperature: 0.5 }, onByDefault: false }]]);
    await page.evaluate(() => { window.toastr.clear(); $('#temp_openai').val(1).trigger('input'); });
});

test('organizing leaves out what the user takes out, and can be undone', async () => {
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    const card = page.locator('.cpm-suggestion', { hasText: 'use the same connection' });
    await expect(card).toContainText('Similar profiles that stay separate: 1');
    await card.getByRole('checkbox').first().uncheck();
    await expect(card.getByRole('button', { name: /^Share between 1/ })).toBeDisabled();
    await card.getByRole('checkbox').first().check();
    await card.getByRole('button', { name: 'Share between 2 profiles' }).click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    expect(await calls()).toEqual([['shareConnection', ['a', 'b']], ['undo shareConnection']]);
});

test('a dismissed suggestion stays away', async () => {
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    const cards = page.locator('.cpm-suggestion');
    const before = await cards.count();
    await cards.first().getByRole('button', { name: 'Keep them independent' }).click();
    await expect(cards).toHaveCount(before - 1);
    expect(await calls()).toEqual([]);
});

test('a model gets nothing without permission, then exactly what was shown, and only sorts', async () => {
    await page.getByRole('button', { name: /Organize profiles/ }).click();
    const dialog = page.locator('.popup', { has: page.locator('.cpm-preview') });
    await page.getByRole('button', { name: 'Let a model sort these' }).click();
    await expect(dialog).toContainText('A made-up model');
    await dialog.locator('.popup-button-cancel').click();
    expect(await calls()).toEqual([]);

    const before = await page.locator('.cpm-suggestion .cpm-section-title').allTextContents();
    await page.getByRole('button', { name: 'Let a model sort these' }).click();
    const shown = JSON.parse(await dialog.locator('.cpm-preview').textContent());
    await dialog.locator('.popup-button-ok').click();
    await expect(page.locator('.cpm-suggestion .cpm-chip')).toHaveText(['Model: belong together', 'Model: keep separate']);
    expect(await page.locator('.cpm-suggestion .cpm-section-title').allTextContents()).toEqual(before.reverse());
    expect(await calls()).toEqual([['ask', shown]]);
});

test('the drawer offers the switches of the selected profile', async () => {
    await expect(page.locator('#connection_profile_quick .cpm-row-name')).toHaveText(['Think more', 'No streaming']);
});
