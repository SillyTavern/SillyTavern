import { test, expect as baseExpect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

// Changes made outside of the window arrive with the next save, which takes a while on a busy computer
const expect = baseExpect.configure({ timeout: 15000 });
test.describe.configure({ mode: 'default', timeout: 60000 });

const PROFILES = [
    { id: 'a', mode: 'cc', name: 'Campaign', api: 'deepseek', preset: 'Default', model: 'deepseek-v4-pro', 'stop-strings': '["END"]', 'start-reply-with': '', exclude: [], 'x-unknown': 1 },
    { id: 'b', mode: 'cc', name: 'Cloud <b>narrative</b>', api: 'openai', preset: 'Default', model: 'gpt-4o', exclude: [] },
    { id: 'c', mode: 'cc', name: 'Bigger brain', model: 'deepseek-v4-pro', exclude: [] },
    { id: 'd', mode: 'tc', name: 'Local', api: 'koboldcpp', preset: 'Default', exclude: [] },
];

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;
/** @type {string[]} Addresses the page asked for */
const requests = [];

test.beforeAll(async ({ browser }) => {
    // Loading the whole app takes long on a busy computer
    test.setTimeout(120000);
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route('**/api/backends/**', route => { requests.push(route.request().url()); return route.fulfill({ json: { data: [] } }); });
    await page.route('**/api/settings/save', route => { requests.push(route.request().url()); return route.fulfill({ json: { result: 'ok' } }); });
    // A fresh account would wait behind the welcome dialog, with the app only partly started
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify({ ...JSON.parse(data.settings), firstRun: false }) } });
    });
    await testSetup.awaitST({ page });
    await page.evaluate(async (profiles) => {
        const { extension_settings } = await import('./scripts/extensions.js');
        const { eventSource, event_types } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        const { power_user } = await import('./scripts/power-user.js');
        const { drawerOperations } = await import('./scripts/extensions/connection-manager/manager/operations.js');
        const { mountProfileManager } = await import('./scripts/extensions/connection-manager/manager/drawer.js');
        const events = [];
        for (const name of ['CONNECTION_PROFILE_LOADED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_DELETED', 'PRESET_CHANGED', 'MAIN_API_CHANGED']) {
            eventSource.on(event_types[name], () => events.push(name));
        }
        const manager = extension_settings.connectionManager;
        manager.profiles.splice(0, manager.profiles.length, ...profiles);
        $('#connection_profiles').empty().append(new Option('<None>', ''), ...profiles.map(x => new Option(x.name, x.id)));
        Object.assign(window, { cpm: { manager, events, oai_settings, power_user, drawerOperations, mountProfileManager, window: mountProfileManager() } });
    }, PROFILES);
});

test.afterAll(() => page.close());

test.beforeEach(async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(async () => {
        await window.cpm.drawerOperations.use('a');
        $('#temp_openai').val(1).trigger('input');
        Object.assign(window.cpm.window, { tab: 'stack', query: '', compareId: null });
        void window.cpm.window.open();
    });
    await expect(page.locator('.cpm-live .cpm-control').first()).toBeVisible();
});

test.afterEach(async () => {
    await page.locator('.cpm-popup > .popup-button-close, .cpm-popup .popup-button-close').first().click();
    await expect(page.locator('.cpm-popup')).toHaveCount(0);
});

test('the connection badge has its whole border', async () => {
    const colors = await page.locator('.cpm-connection .cpm-chip').evaluate(chip => {
        const { borderTopColor, borderBottomColor } = getComputedStyle(chip);
        return [borderTopColor, borderBottomColor];
    });
    expect(colors[0]).toBe(colors[1]);
});

test('looking at profiles changes nothing and asks nobody', async () => {
    const state = () => page.evaluate(() => JSON.stringify([window.cpm.manager, window.cpm.oai_settings, window.cpm.power_user]));
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1500)));
    const before = await state();
    requests.length = 0;
    await page.evaluate(() => { window.cpm.events.length = 0; });

    for (const name of ['Cloud', 'Bigger brain', 'Local', 'Campaign']) {
        await page.locator('.cpm-library .cpm-row', { hasText: name }).click();
        for (const tab of ['Compare', 'Usage', 'Settings']) {
            await page.getByRole('tab', { name: tab }).click();
        }
    }
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1500)));

    expect(await state()).toBe(before);
    expect(requests).toEqual([]);
    expect(await page.evaluate(() => window.cpm.events)).toEqual([]);
});

test('a name is shown as text, never as markup', async () => {
    await page.locator('.cpm-library .cpm-row', { hasText: 'Cloud' }).click();
    await expect(page.locator('.cpm-name')).toHaveText('Cloud <b>narrative</b>');
    await expect(page.locator('.cpm b')).toHaveCount(0);
});

test('a profile without an API is a partial one, and search filters the library', async () => {
    const titles = page.locator('.cpm-library .cpm-group-title');
    await expect(titles).toHaveText([/Profiles\s*3/, /Partial profiles\s*1/]);
    await page.getByRole('searchbox', { name: 'Search profiles' }).fill('gpt');
    await expect(page.locator('.cpm-library .cpm-row-name')).toHaveText(['Cloud <b>narrative</b>']);
    await expect(page.getByRole('searchbox', { name: 'Search profiles' })).toBeFocused();
});

test('using a profile loads it once and marks it as in use', async () => {
    await page.locator('.cpm-library .cpm-row', { hasText: 'Cloud' }).click();
    await page.evaluate(() => { window.cpm.events.length = 0; });
    await page.getByRole('button', { name: 'Use profile' }).click();
    await expect(page.locator('.cpm-detail .cpm-chip')).toHaveText('In use');
    const result = await page.evaluate(() => ({
        loaded: window.cpm.events.filter(x => x === 'CONNECTION_PROFILE_LOADED').length,
        selected: window.cpm.manager.selectedProfile,
        dropdown: $('#connection_profiles').val(),
        source: window.cpm.oai_settings.chat_completion_source,
    }));
    expect(result).toEqual({ loaded: 1, selected: 'b', dropdown: 'b', source: 'openai' });
});

test('changes in the live setup are listed and can be taken back, without touching the profile', async () => {
    const saved = await page.evaluate(() => {
        $('#start_reply_with').val('Sure').trigger('input');
        $('#temp_openai').val(0.5).trigger('input');
        return JSON.stringify(window.cpm.manager.profiles);
    });
    await expect(page.locator('.cpm-changes li')).toHaveText(/Start Reply With\s*Sure \(saved: Empty\)/);
    await page.getByRole('button', { name: 'Revert "Start Reply With" to the saved value' }).click();
    await expect(page.locator('.cpm-changes li')).toHaveCount(0);
    await page.locator('[data-key="revert-preset:temperature"]').click();
    await expect(page.getByRole('spinbutton', { name: 'Temperature' })).toHaveValue('1');

    const after = await page.evaluate(() => ({ start: window.cpm.power_user.user_prompt_bias, temperature: window.cpm.oai_settings.temp_openai, profiles: JSON.stringify(window.cpm.manager.profiles) }));
    expect(after).toEqual({ start: '', temperature: 1, profiles: saved });
});

test('a number that is being typed survives a change elsewhere, and an empty one is ignored', async () => {
    const temperature = page.getByRole('spinbutton', { name: 'Temperature' });
    await temperature.click();
    await temperature.fill('0.6');
    await page.evaluate(async () => {
        const { eventSource, event_types } = await import('./script.js');
        await eventSource.emit(event_types.SETTINGS_UPDATED);
        await new Promise(resolve => setTimeout(resolve, 400));
    });
    await expect(temperature).toHaveValue('0.6');
    await temperature.press('Tab');
    await expect.poll(() => page.evaluate(() => window.cpm.oai_settings.temp_openai)).toBe(0.6);

    await temperature.fill('');
    await temperature.press('Tab');
    await expect(temperature).toHaveValue('0.6');
});

test('the library works with the keyboard', async () => {
    await page.locator('.cpm-library .cpm-row', { hasText: 'Campaign' }).focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('.cpm-name')).toHaveText('Cloud <b>narrative</b>');
    await expect(page.locator('.cpm-library .cpm-row', { hasText: 'Cloud' })).toBeFocused();
});

test('a narrow screen shows one area at a time', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.cpm-detail')).toBeVisible();
    await expect(page.locator('.cpm-library')).toBeHidden();
    await page.getByRole('button', { name: 'Library' }).click();
    await page.locator('.cpm-library .cpm-row', { hasText: 'Local' }).click();
    await expect(page.locator('.cpm-name')).toHaveText('Local');
    await expect(page.locator('.cpm-library')).toBeHidden();
    const overflow = await page.evaluate(() => document.querySelector('.cpm-detail').scrollWidth - document.querySelector('.cpm-detail').clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
});
