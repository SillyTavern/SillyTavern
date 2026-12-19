import { expect, test } from '@playwright/test';
import { createCharacters, deleteTestData, mockWriter, run } from './decision-test-utils.js';
import { testSetup } from './frontent-test-utils.js';

/** Switching the Connection Profiles extension off and on again, like a user does it. `ExtensionsSwitchedOff` has everything that has to work without it. */

const ADAPTIVE = { kind: 'adaptive', decisionProfileId: 'judge', routingInstruction: 'Which one fits?', classes: [] };
const PROFILES = [
    { id: 'story', mode: 'cc', name: 'Story', api: 'openai', model: 'gpt-4o', preset: 'Default', exclude: [], stack: [{ id: 'on-calm', profileId: 'calm' }, { id: 'on-mood', profileId: 'mood' }] },
    { id: 'quick', mode: 'cc', name: 'Quick', api: 'openai', model: 'gpt-4o-mini', preset: 'Default', exclude: [] },
    { id: 'calm', mode: 'cc', name: 'Calm', values: { temperature: 0.4 }, exclude: ['api', 'preset', 'model'] },
    { id: 'wild', mode: 'cc', name: 'Wild', values: { temperature: 1.4 }, exclude: ['api', 'preset', 'model'] },
    { id: 'judge', kind: 'decision', name: 'Jev', protocol: 'systemone', url: 'https://decisions.example/v1/systemone', model: 'jev-test' },
    { ...ADAPTIVE, id: 'mood', name: 'Mood', candidates: [{ profileId: 'calm', description: 'Quiet scenes' }, { profileId: 'wild', description: 'Fights' }], fallbackProfileId: 'calm' },
    { ...ADAPTIVE, id: 'route', name: 'Route', candidates: [{ profileId: 'story', description: 'Long scenes' }, { profileId: 'quick', description: 'Small talk' }], fallbackProfileId: 'quick' },
].sort((a, b) => a.id.localeCompare(b.id));

/** @type {any} Settings that the page saved last. The server never gets them. */
let saved;
/** @type {string[]} */
let pageErrors = [];
/** @type {string[]} */
let avatars = [];

/**
 * @param {import('@playwright/test').Page} page Page
 */
async function load(page) {
    saved = null;
    pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/api/settings/save', async route => {
        saved = route.request().postDataJSON();
        await route.fulfill({ json: { result: 'ok' } });
    });
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = saved ?? { ...JSON.parse(data.settings), firstRun: false, username: 'User' };
        if (!saved) {
            settings.extension_settings = {
                ...settings.extension_settings,
                disabledExtensions: [],
                connectionManager: { selectedProfile: 'story', profiles: PROFILES },
                decisionModels: { profileId: 'judge', routing: { profileId: 'route' } },
            };
        }
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await testSetup.awaitST({ page });
    await isReady(page);
}

const isReady = page => page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
/** @returns {Promise<any>} What is saved, in a fixed order, because the extension sorts its list by name */
const getManager = page => page.evaluate(() => {
    const { profiles, selectedProfile } = SillyTavern.getContext().extensionSettings.connectionManager;
    return { selectedProfile, profiles: profiles.toSorted((a, b) => a.id.localeCompare(b.id)) };
});

/**
 * Uses the switch in the window "Manage extensions", and closes the window, which reloads the page.
 * @param {import('@playwright/test').Page} page Page
 */
async function switchExtension(page) {
    await page.evaluate(() => { $('#extensions_details').trigger('click'); });
    await page.locator('.extension_block[data-name="connection-manager"] .extension_toggle input').click();
    await Promise.all([
        page.waitForEvent('load'),
        page.locator('dialog[open]').filter({ has: page.locator('.extensions_info') }).locator('.popup-button-ok').click(),
    ]);
    await page.waitForFunction(() => document.getElementById('preloader') === null);
    await isReady(page);
}

/**
 * Creates a character and lets a stand-in write with settings that no profile has.
 * @param {import('@playwright/test').Page} page Page
 * @returns {Promise<any[]>} Requests as the browser sent them
 */
async function prepareChat(page) {
    avatars = await createCharacters(page, [{ name: 'Profileless', first_mes: 'Hi.' }]);
    const written = await mockWriter(page, (_, index) => `Reply ${index}`);
    await page.evaluate(async () => { (await import('./scripts/openai.js')).oai_settings.temp_openai = 0.77; });
    await run(page, '/go Profileless');
    return written;
}

test.afterEach(async ({ page }) => {
    await deleteTestData(page, avatars);
    avatars = [];
});

test('it can be switched off and on again without losing anything', async ({ page }) => {
    // The app loads three times
    test.setTimeout(120000);
    await load(page);
    await expect(page.locator('#connection_profile_quick')).toBeAttached();

    await switchExtension(page);
    await expect(page.locator('#connection_profiles, .cpm-quick')).toHaveCount(0);
    expect(await getManager(page), 'everything stays for later').toEqual({ selectedProfile: 'story', profiles: PROFILES });
    const written = await prepareChat(page);
    await run(page, '/send Hello | /trigger await=true');
    expect(written[0]).toMatchObject({ model: 'writer-test-model', temperature: 0.77 });

    await switchExtension(page);
    await expect(page.locator('#connection_profile_quick')).toBeAttached();
    expect(await getManager(page)).toEqual({ selectedProfile: 'story', profiles: PROFILES });
    expect(pageErrors).toEqual([]);
});
