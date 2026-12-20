import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * What Connection Profiles did before version 2.0. Scripts, extensions and saved settings rely on all of it.
 * These tests describe the old behavior. If one fails, the new version broke something that people use.
 */

test.describe.configure({ mode: 'default', timeout: 60000 });

/** Records as an older version saved them, one with a field that no version knows */
const LEGACY_PROFILES = [
    { id: 'legacy-full', mode: 'cc', name: 'Legacy Full', api: 'deepseek', preset: 'Default', model: 'deepseek-v4-pro', 'stop-strings': '["END"]', 'start-reply-with': 'Sure:', exclude: [], 'x-unknown': { keep: ['me'] } },
    { id: 'legacy-partial', mode: 'cc', name: 'Legacy Partial', 'start-reply-with': 'Hm,', exclude: ['api', 'preset', 'model', 'stop-strings'] },
    { id: 'legacy-cleared', mode: 'cc', name: 'Legacy Cleared', 'stop-strings': '', 'start-reply-with': '', exclude: [] },
];

/** The app takes long to load, so all tests share one page and get fresh records. @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    page = await browser.newPage();
    // The tests are about profiles. No provider is asked for anything, and nothing is written to the account.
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
        const { extension_settings } = await import('./scripts/extensions.js');
        const { SlashCommandParser } = await import('./scripts/slash-commands/SlashCommandParser.js');
        const { eventSource, event_types } = await import('./script.js');
        const { power_user } = await import('./scripts/power-user.js');
        const { oai_settings } = await import('./scripts/openai.js');
        const events = [];
        for (const name of ['CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_LOADED', 'CONNECTION_PROFILE_DELETED']) {
            eventSource.on(event_types[name], (...args) => events.push([name, ...args.map(x => typeof x === 'string' ? x : x?.name)]));
        }
        const run = (command, args = {}, value = '') => SlashCommandParser.commands[command].callback(args, value);
        Object.assign(window, { legacy: { manager: extension_settings.connectionManager, events, run, power_user, oai_settings } });
    });
});

test.afterAll(() => page.close());

test.beforeEach(() => page.evaluate(async (profiles) => {
    const { manager, events, run } = window.legacy;
    await run('profile', {}, '<None>');
    manager.profiles.splice(0, manager.profiles.length, ...profiles);
    document.getElementById('connection_profiles').replaceChildren(new Option('<None>', ''), ...profiles.map(x => new Option(x.name, x.id)));
    events.length = 0;
}, LEGACY_PROFILES));

test('loading a profile applies it, keeps the record and emits one event', async () => {
    const result = await page.evaluate(async () => {
        const { manager, events, run, power_user, oai_settings } = window.legacy;
        const before = JSON.stringify(manager.profiles);
        const returned = await run('profile', { timeout: '0' }, 'Legacy Full');
        return {
            returned,
            current: await run('profile'),
            selected: manager.selectedProfile,
            dropdown: $('#connection_profiles').val(),
            source: oai_settings.chat_completion_source,
            model: oai_settings.deepseek_model,
            stop: power_user.custom_stopping_strings,
            start: power_user.user_prompt_bias,
            events,
            unchanged: JSON.stringify(manager.profiles) === before,
        };
    });
    expect(result).toEqual({
        returned: 'Legacy Full',
        current: 'Legacy Full',
        selected: 'legacy-full',
        dropdown: 'legacy-full',
        source: 'deepseek',
        model: 'deepseek-v4-pro',
        stop: '["END"]',
        start: 'Sure:',
        events: [['CONNECTION_PROFILE_LOADED', 'Legacy Full']],
        unchanged: true,
    });
});

test('an omitted setting follows the previous setup, and an empty one clears it', async () => {
    const result = await page.evaluate(async () => {
        const { run, power_user, oai_settings } = window.legacy;
        const state = () => [oai_settings.chat_completion_source, power_user.custom_stopping_strings, power_user.user_prompt_bias];
        await run('profile', { timeout: '0' }, 'Legacy Full');
        await run('profile', { timeout: '0' }, 'Legacy Partial');
        const overFull = state();

        await run('api', { quiet: 'true' }, 'openai');
        await run('stop-strings', {}, '["OTHER"]');
        await run('profile', { timeout: '0' }, 'Legacy Partial');
        const overOther = state();

        await run('profile', { timeout: '0' }, 'Legacy Cleared');
        return { overFull, overOther, cleared: state() };
    });
    expect(result.overFull).toEqual(['deepseek', '["END"]', 'Hm,']);
    expect(result.overOther).toEqual(['openai', '["OTHER"]', 'Hm,']);
    // Cleared stopping strings are saved as an empty list.
    expect(result.cleared).toEqual(['openai', '[]', '']);
});

test('a saved model that the provider does not list is replaced by a similar one, and the record keeps it', async () => {
    const result = await page.evaluate(async () => {
        const { manager, run, oai_settings } = window.legacy;
        const profile = manager.profiles.find(x => x.id === 'legacy-full');
        profile.model = 'deepseek-flash-old';
        await run('profile', { timeout: '0' }, 'Legacy Full');
        return { used: oai_settings.deepseek_model, saved: profile.model };
    });
    expect(result.saved).toBe('deepseek-flash-old');
    expect(result.used).not.toBe('deepseek-flash-old');
});

test('<None> forgets the selection and leaves the settings alone', async () => {
    const result = await page.evaluate(async () => {
        const { manager, events, run, power_user } = window.legacy;
        await run('profile', { timeout: '0' }, 'Legacy Full');
        const returned = await run('profile', {}, '<None>');
        return { returned, current: await run('profile'), selected: manager.selectedProfile, start: power_user.user_prompt_bias, events };
    });
    expect(result).toEqual({
        returned: '<None>',
        current: '<None>',
        selected: null,
        start: 'Sure:',
        events: [['CONNECTION_PROFILE_LOADED', 'Legacy Full'], ['CONNECTION_PROFILE_LOADED', '<None>']],
    });
});

test('names match exactly first, then fuzzily, and a wrong name does nothing', async () => {
    const result = await page.evaluate(async () => {
        const { manager, run } = window.legacy;
        const exact = JSON.parse(await run('profile-get', {}, 'Legacy Partial')).id;
        const fuzzy = JSON.parse(await run('profile-get', {}, 'legacy clear')).id;
        const missing = await run('profile', { timeout: '0' }, 'zzzzqqqq');
        return { exact, fuzzy, missing, selected: manager.selectedProfile, list: JSON.parse(await run('profile-list')).sort() };
    });
    expect(result).toEqual({
        exact: 'legacy-partial',
        fuzzy: 'legacy-cleared',
        missing: '',
        selected: null,
        list: ['Legacy Cleared', 'Legacy Full', 'Legacy Partial'],
    });
});

test('/profile-get returns the whole record, with fields nobody knows', async () => {
    const record = await page.evaluate(async () => JSON.parse(await window.legacy.run('profile-get', {}, 'Legacy Full')));
    expect(record).toEqual(LEGACY_PROFILES[0]);
});

test('/profile-create selects the new profile and emits only the created event', async () => {
    const result = await page.evaluate(async () => {
        const { manager, events, run } = window.legacy;
        await run('api', { quiet: 'true' }, 'deepseek');
        const returned = await run('profile-create', {}, 'Made by a script');
        const profile = manager.profiles.find(x => x.name === 'Made by a script');
        return { returned, isSelected: manager.selectedProfile === profile.id, mode: profile.mode, api: profile.api, exclude: profile.exclude, isUuid: /^[0-9a-f-]{36}$/.test(profile.id), events };
    });
    expect(result).toEqual({
        returned: 'Made by a script',
        isSelected: true,
        mode: 'cc',
        api: 'deepseek',
        exclude: [],
        isUuid: true,
        events: [['CONNECTION_PROFILE_CREATED', 'Made by a script']],
    });
});

test('/profile-update records the current settings, but not the excluded ones, and keeps the id', async () => {
    const result = await page.evaluate(async () => {
        const { manager, events, run } = window.legacy;
        await run('profile', { timeout: '0' }, 'Legacy Full');
        await run('profile', { timeout: '0' }, 'Legacy Partial');
        events.length = 0;
        await run('start-reply-with', {}, 'Changed');
        const returned = await run('profile-update');
        const profile = manager.profiles.find(x => x.id === 'legacy-partial');
        return { returned, start: profile['start-reply-with'], hasApi: Object.hasOwn(profile, 'api'), exclude: profile.exclude, events };
    });
    expect(result).toEqual({
        returned: 'Legacy Partial',
        start: 'Changed',
        hasApi: false,
        exclude: LEGACY_PROFILES[1].exclude,
        events: [['CONNECTION_PROFILE_UPDATED', 'Legacy Partial', 'Legacy Partial']],
    });
});

test('the controls that extensions use are there, and the dropdown switches profiles', async () => {
    const ids = ['connection_profiles', 'view_connection_profile', 'create_connection_profile', 'update_connection_profile', 'edit_connection_profile', 'reload_connection_profile', 'delete_connection_profile', 'connection_profile_details_content', 'connection_profile_spinner'];
    expect(await page.evaluate(list => list.filter(id => !document.getElementById(id)), ids)).toEqual([]);

    const result = await page.evaluate(async () => {
        const { manager, events } = window.legacy;
        const { eventSource, event_types } = await import('./script.js');
        const loaded = new Promise(resolve => eventSource.once(event_types.CONNECTION_PROFILE_LOADED, resolve));
        const select = /** @type {HTMLSelectElement} */ (document.getElementById('connection_profiles'));
        select.value = 'legacy-full';
        select.dispatchEvent(new Event('change'));
        await loaded;
        return { selected: manager.selectedProfile, events };
    });
    expect(result).toEqual({ selected: 'legacy-full', events: [['CONNECTION_PROFILE_LOADED', 'Legacy Full']] });
});
