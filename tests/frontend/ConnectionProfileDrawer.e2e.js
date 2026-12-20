import { test, expect as baseExpect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/** The Connection Profiles section of the API drawer, with the real way to load profiles. */

const expect = baseExpect.configure({ timeout: 15000 });
test.describe.configure({ mode: 'default', timeout: 60000 });

const STORY = { id: 'story', mode: 'cc', name: 'Story', description: 'Long scenes', api: 'openai', model: 'gpt-4o', preset: 'Default', exclude: [] };
const QUICK = { id: 'quick', mode: 'cc', name: 'Quick', api: 'openai', model: 'gpt-4o-mini', preset: 'Default', exclude: [] };
const CALM = { id: 'calm', mode: 'cc', name: 'Calm', values: { temperature: 0.4 }, exclude: ['api', 'preset', 'model'] };
const WILD = { id: 'wild', mode: 'cc', name: 'Wild', values: { temperature: 1.4 }, exclude: ['api', 'preset', 'model'] };
const PREFILL = { id: 'prefill', mode: 'cc', name: 'Prefill', 'start-reply-with': 'Hm,', exclude: ['api', 'preset', 'model', 'stop-strings'] };

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;

const drawer = () => page.locator('#connection_profile_quick');
const card = () => drawer().getByRole('region', { name: 'Profile in use' });
const tile = name => drawer().locator('.cpm-tiles .cpm-row').filter({ has: page.getByText(name, { exact: true }) });
const selected = () => page.evaluate(() => SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile);
const setProfiles = profiles => page.evaluate(async list => {
    const { extensionSettings, eventSource, event_types } = SillyTavern.getContext();
    const manager = extensionSettings.connectionManager;
    manager.profiles.splice(0, manager.profiles.length, ...list);
    document.getElementById('connection_profiles').replaceChildren(new Option('<None>', ''), ...list.map(x => new Option(x.name, x.id)));
    await eventSource.emit(event_types.SETTINGS_UPDATED);
}, profiles);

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
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    await page.locator('#sys-settings-button .drawer-toggle').click();
});

test.afterAll(() => page.close());

test.beforeEach(async () => {
    await page.evaluate(async () => {
        const { mountProfileManager } = await import('./scripts/extensions/connection-manager/manager/drawer.js');
        await SillyTavern.getContext().executeSlashCommandsWithOptions('/profile <None>');
        mountProfileManager();
    });
    await setProfiles([STORY, QUICK, PREFILL]);
    await expect(tile('Quick')).toBeVisible();
});

test('it shows what is in use, and one click switches', async () => {
    await expect(card()).toContainText('No profile');
    await tile('Story').click();
    await expect(card()).toContainText('Story');
    await expect(card()).toContainText('gpt-4o · openai');
    await expect(tile('Story')).toHaveAttribute('aria-current', 'true');
    expect(await selected()).toBe('story');
    await expect(page.locator('#connection_profiles'), 'scripts read it from there').toHaveValue('story');

    await tile('Quick').click();
    await expect(card()).toContainText('gpt-4o-mini · openai');
    await card().getByRole('button', { name: 'Deselect profile' }).click();
    await expect(card()).toContainText('No profile');
    await expect(card(), 'the settings stay').toContainText('gpt-4o-mini · openai');
    expect(await selected()).toBeNull();
});

test('changes can be taken back or saved where they happen', async () => {
    const values = () => page.evaluate(() => [$('#temp_openai').val(), $('#model_openai_select').val()]);
    await tile('Story').click();
    await expect(card()).toContainText('gpt-4o · openai');
    const undo = card().getByRole('button', { name: 'Undo' });
    // Other tests may have left a value that differs from the settings preset
    await page.evaluate(() => { $('#stream_toggle').prop('checked', true).trigger('change'); $('#temp_openai').val(1).trigger('input'); });
    const before = await values();

    await page.evaluate(() => { $('#temp_openai').val(0.35).trigger('input'); $('#model_openai_select').val('gpt-4o-mini').trigger('change'); });
    await expect(card()).toContainText(/Changed: .*Model.*Temperature/);
    await undo.click();
    await expect.poll(values).toEqual(before);
    await expect(undo).toHaveCount(0);

    await page.evaluate(() => $('#model_openai_select').val('gpt-4o-mini').trigger('change'));
    await card().getByRole('button', { name: 'Save', exact: true }).click();
    await expect(undo).toHaveCount(0);
    expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.id === 'story').model)).toBe('gpt-4o-mini');
});

test('a change saved as a partial profile can be turned off and on', async () => {
    const temperature = () => page.evaluate(() => Number($('#temp_openai').val()));
    await page.evaluate(() => { $('#stream_toggle').prop('checked', true).trigger('change'); $('#temp_openai').val(1).trigger('input'); });
    await tile('Story').click();
    await expect(card()).toContainText('gpt-4o · openai');
    await page.evaluate(() => $('#temp_openai').val(1.3).trigger('input'));
    await card().getByRole('button', { name: 'Save as partial profile' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.locator('input[type=text]').first().fill('Loud');
    await dialog.getByText('Save', { exact: true }).click();
    const pill = card().getByRole('switch', { name: 'Loud' });
    await expect(pill).toHaveAttribute('aria-checked', 'true');
    expect(await temperature()).toBe(1.3);
    await pill.click();
    await expect.poll(temperature).toBe(1);
    await pill.click();
    await expect.poll(temperature).toBe(1.3);
    await pill.click();
    await expect.poll(temperature).toBe(1);
});

test('saving asks first if other profiles use the connection', async () => {
    const getModel = () => page.evaluate(() => SillyTavern.getContext().extensionSettings.connectionManager.profiles[0].model);
    await setProfiles([STORY, { id: 'twin', mode: 'cc', name: 'Twin', connectionProfileId: 'story', exclude: ['api', 'model', 'secret-id', 'proxy'] }]);
    await tile('Story').click();
    await expect(tile('Story')).toHaveAttribute('aria-current', 'true');
    await page.evaluate(() => $('#model_openai_select').val('gpt-4o-mini').trigger('change'));
    const dialog = page.locator('dialog[open]');
    await card().getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toContainText('Twin');
    await dialog.getByText('Cancel', { exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await getModel()).toBe('gpt-4o');
    await card().getByRole('button', { name: 'Save', exact: true }).click();
    await dialog.getByText('Save for all', { exact: true }).click();
    await expect.poll(getModel).toBe('gpt-4o-mini');
});

test('a partial profile without effect says so', async () => {
    await setProfiles([{ ...STORY, stack: [{ id: 'on-calm', profileId: 'calm' }, { id: 'on-wild', profileId: 'wild' }] }, CALM, WILD]);
    await tile('Story').click();
    await expect(card()).toContainText('Overridden: Calm');
    await card().getByRole('switch', { name: 'Wild' }).click();
    await expect(card()).not.toContainText('No effect right now');
});

test('partial profiles go on top and off again with one click', async () => {
    const temperature = () => page.evaluate(() => Number($('#temp_openai').val()));
    const pill = name => card().getByRole('switch', { name });
    await page.evaluate(() => { $('#stream_toggle').prop('checked', true).trigger('change'); $('#temp_openai').val(1).trigger('input'); });
    await setProfiles([{ ...STORY, stack: [{ id: 'on-calm', profileId: 'calm' }] }, QUICK, CALM, WILD]);
    await tile('Story').click();
    await expect(pill('Calm')).toBeChecked();
    await expect.poll(temperature).toBe(0.4);
    await expect(tile('Calm'), 'it is shown once').toHaveCount(0);

    await tile('Wild').click();
    await expect(pill('Wild')).toBeChecked();
    await expect.poll(temperature).toBe(1.4);
    expect(await selected(), 'the main profile stays').toBe('story');

    // A change by hand is taken back without dropping what is on top
    await page.evaluate(() => $('#temp_openai').val(0.9).trigger('input'));
    await card().getByRole('button', { name: 'Undo' }).click();
    await expect.poll(temperature).toBe(1.4);
    await expect(card().getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await expect(pill('Wild')).toBeChecked();

    await pill('Wild').click();
    await expect(pill('Wild')).not.toBeChecked();
    await expect.poll(temperature).toBe(0.4);
    await pill('Calm').click();
    await expect.poll(temperature).toBe(1);

    await tile('Quick').click();
    await expect(card()).toContainText('gpt-4o-mini');
    await expect(card().getByRole('switch')).toHaveCount(0);
    await tile('Story').click();
    await expect(card().getByRole('switch'), 'only what is saved comes back').toHaveText(['Calm']);
    await expect(pill('Calm')).toBeChecked();
});

test('a partial profile is only offered for the profiles it is available for', async () => {
    const extra = Array.from({ length: 8 }, (_, i) => ({ ...QUICK, id: `extra-${i}`, name: `Extra ${i}` }));
    await setProfiles([STORY, QUICK, CALM, { ...WILD, onlyFor: ['story'] }, ...extra]);
    await expect(tile('Wild'), 'no profile is in use').toBeVisible();
    await tile('Quick').click();
    await expect(tile('Quick')).toHaveAttribute('aria-current', 'true');
    await expect(tile('Calm')).toBeVisible();
    await expect(tile('Wild')).toHaveCount(0);
    const search = drawer().getByRole('searchbox');
    await search.fill('wild');
    await expect(tile('Wild')).toBeVisible();
    await search.fill('');
    await tile('Story').click();
    await expect(tile('Story')).toHaveAttribute('aria-current', 'true');
    await expect(tile('Wild')).toBeVisible();
});

test('the old controls are out of sight, and still there for extensions', async () => {
    for (const id of ['connection_profiles', 'view_connection_profile', 'create_connection_profile', 'update_connection_profile', 'edit_connection_profile', 'reload_connection_profile', 'delete_connection_profile']) {
        await expect(page.locator(`#${id}`)).toBeAttached();
        await expect(page.locator(`#${id}`)).toBeHidden();
    }
    await page.evaluate(() => $('#delete_connection_profile').after('<i id="zz_extension" class="menu_button fa-solid fa-bug"></i>'));
    await expect(page.locator('#zz_extension')).toBeVisible();
    await page.evaluate(() => $('#zz_extension').remove());
});

test('profiles with the same name can both be used', async () => {
    await setProfiles([STORY, { ...QUICK, name: 'Story' }]);
    await expect(tile('Story')).toHaveCount(2);
    await tile('Story').nth(1).click();
    await expect(card()).toContainText('gpt-4o-mini · openai');
    expect(await selected()).toBe('quick');
});

test('"Reload" goes back to what is saved, with the stack and a name that exists twice', async () => {
    const temperature = () => page.evaluate(() => Number($('#temp_openai').val()));
    await setProfiles([{ ...QUICK, name: 'Story' }, { ...STORY, stack: [{ id: 'on-calm', profileId: 'calm' }] }, CALM, WILD]);
    await tile('Story').filter({ hasText: /gpt-4o(?!-mini)/ }).click();
    await expect.poll(temperature).toBe(0.4);
    await tile('Wild').click();
    await expect.poll(temperature).toBe(1.4);
    await page.evaluate(() => $('#temp_openai').val(0.9).trigger('input'));

    await drawer().getByRole('button', { name: 'Manage profiles' }).click();
    await page.locator('.cpm-popup').getByRole('button', { name: 'Reload' }).click();
    await expect.poll(temperature).toBe(0.4);
    await page.locator('.cpm-popup .popup-button-close').click();
    await expect(card().getByRole('switch'), 'what was on top for now is gone').toHaveText(['Calm']);
    expect(await selected()).toBe('story');
});

test('another choice replaces one that is still loading', async () => {
    await page.evaluate(async () => {
        const { mountProfileManager } = await import('./scripts/extensions/connection-manager/manager/drawer.js');
        const { drawerOperations } = await import('./scripts/extensions/connection-manager/manager/operations.js');
        mountProfileManager({ ...drawerOperations, use: id => id === 'story' ? new Promise((_, reject) => { window.failStory = () => reject(new Error('Too late')); }) : drawerOperations.use(id) });
    });
    await tile('Story').click();
    await expect(tile('Story')).toHaveAttribute('aria-busy', 'true');
    await tile('Quick').click();
    await expect(tile('Quick')).toHaveAttribute('aria-current', 'true');
    await page.evaluate(() => window.failStory());
    await expect(drawer().locator('[aria-busy]')).toHaveCount(0);
    await expect(page.locator('.toast-error')).toHaveCount(0);
    expect(await selected()).toBe('quick');
});

test('many profiles can be searched, with favorites first', async () => {
    await expect(drawer().getByRole('searchbox')).toHaveCount(0);
    await page.evaluate(async () => {
        const { accountStorage } = await import('./scripts/util/AccountStorage.js');
        accountStorage.setItem('ConnectionProfiles_favorites', JSON.stringify(['p7']));
    });
    await setProfiles(Array.from({ length: 30 }, (_, i) => ({ ...QUICK, id: `p${i}`, name: `Model ${i}` })));
    await expect(drawer().locator('.cpm-tiles .cpm-row')).toHaveCount(30);
    await expect(drawer().locator('.cpm-tiles .cpm-row').first()).toContainText('Model 7');
    expect((await drawer().locator('.cpm-tiles').boundingBox()).height, 'the settings below stay close').toBeLessThan(260);
    await drawer().getByRole('searchbox').pressSequentially('model 12');
    await expect(drawer().locator('.cpm-tiles .cpm-row')).toHaveText([/Model 12/]);
    await expect(drawer().getByRole('searchbox')).toBeFocused();
    await page.evaluate(async () => (await import('./scripts/util/AccountStorage.js')).accountStorage.removeItem('ConnectionProfiles_favorites'));
});
