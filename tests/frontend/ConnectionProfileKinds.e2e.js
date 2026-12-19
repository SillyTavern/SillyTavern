import { readFile } from 'node:fs/promises';
import { test, expect as baseExpect } from '@playwright/test';
import { createCharacters, deleteTestData, mockDecisionServer, mockWriter, setupDecisions } from './decision-test-utils.js';

/** The manager with the real profile core: composed, decision and adaptive profiles, files, and swipes with another connection. */

const expect = baseExpect.configure({ timeout: 15000 });
test.describe.configure({ mode: 'default', timeout: 60000 });

const PROFILES = [
    { id: 'style', mode: 'cc', name: 'Style', 'start-reply-with': 'So', 'stop-strings': '["STYLE"]' },
    { id: 'fast', mode: 'cc', name: 'Fast', api: 'openai', model: 'gpt-4o-mini', preset: 'Default', 'secret-id': 'openai-key', 'stop-strings': '["FAST"]', proxy: 'None', description: 'Everyday talk' },
    { id: 'quality', mode: 'cc', name: 'Quality', api: 'claude', model: 'claude-sonnet-4-5', 'secret-id': 'claude-key', proxy: 'None' },
    { id: 'scene', mode: 'cc', name: 'Scene', model: 'gpt-4o', 'start-reply-with': '', connectionProfileId: 'fast', stack: [{ id: 'l1', profileId: 'style' }, { id: 'l2', profileId: 'gone' }] },
    { id: 'future', kind: 'orchestra', name: 'From tomorrow', parts: [1] },
];

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;
/** @type {string[]} */
let avatars = [];

const row = name => page.locator('.cpm-library .cpm-row', { hasText: name });
const dialog = () => page.locator('dialog.popup[open]').last();
const saved = name => page.evaluate(name => structuredClone(SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.name === name)), name);
const closeManager = async () => {
    // It may still be closing because of a key that was pressed before
    const close = page.locator('.cpm-popup .popup-button-close').first();
    await expect(async () => {
        if (await close.count()) await close.click({ timeout: 1000 });
        await expect(page.locator('.cpm-popup')).toHaveCount(0, { timeout: 1000 });
    }).toPass();
};

test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await setupDecisions({ page });
});

test.afterAll(async () => {
    await deleteTestData(page, avatars);
    await page.close();
});

test.beforeEach(async () => {
    await page.evaluate(async (profiles) => {
        const context = SillyTavern.getContext();
        const { secret_state } = await import('./scripts/secrets.js');
        secret_state.api_key_openai = [{ id: 'openai-key', value: '***', label: 'A', active: true }];
        secret_state.api_key_claude = [{ id: 'claude-key', value: '***', label: 'B', active: true }];
        const list = context.extensionSettings.connectionManager.profiles;
        const jev = list.find(x => x.name === 'Jev');
        list.splice(0, list.length, jev, ...structuredClone(profiles));
        context.extensionSettings.connectionManager.selectedProfile = null;
        Object.assign(context.extensionSettings.decisionModels, { profileId: jev.id });
        Object.assign(context.extensionSettings.decisionModels.routing, { profileId: '', characters: {}, groups: {} });
        window.toastr.clear();
    }, PROFILES);
    await page.evaluate(() => document.querySelector('[data-key="manage"]').click());
    await expect(page.locator('.cpm-live .cpm-control').first()).toBeVisible();
});

test.afterEach(async () => {
    // Escape would close the manager while a smaller dialog is still fading out
    while (await page.locator('dialog.popup[open]:not(.cpm-popup):not([closing])').count()) await page.keyboard.press('Escape');
    if (await page.locator('.cpm-popup').count()) await closeManager();
});

test('a profile shows the decision model it selects, also while Decision Models is off', async () => {
    const jev = await saved('Jev');
    await page.evaluate(async (id) => {
        const { profiles } = SillyTavern.getContext().extensionSettings.connectionManager;
        Object.assign(profiles.find(x => x.id === 'fast'), { 'decision-profile': id });
        const settings = await import('./scripts/extensions/decision-models/settings.js');
        await settings.setDefaultDecisionProfile('');
    }, jev.id);
    await row('Fast').click();
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.locator('.cpm-detail .cpm-value', { hasText: 'Decision Model' })).toContainText('Jev');
    await row('Jev').click();
    await page.getByRole('tab', { name: 'Usage' }).click();
    await expect(page.locator('.cpm-detail')).toContainText('Decision model');

    const read = () => page.evaluate(async () => {
        const { readLiveSetup } = await import('./scripts/extensions/connection-manager/manager/live.js');
        const { getLiveChanges } = await import('./scripts/extensions/connection-manager/manager/fields.js');
        const profile = SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.id === 'fast');
        const { values } = await readLiveSetup();
        return { value: values['decision-profile'], isChanged: getLiveChanges(profile, values).some(x => x.key === 'decision-profile') };
    });
    expect(await read()).toEqual({ value: '', isChanged: true });
    const disabledExtensions = await page.evaluate(() => structuredClone(SillyTavern.getContext().extensionSettings.disabledExtensions));
    try {
        await page.evaluate(() => SillyTavern.getContext().extensionSettings.disabledExtensions.push('decision-models'));
        expect(await read()).toEqual({ value: undefined, isChanged: false });
        await page.locator('.cpm-library input[type="search"]').fill('Jev');
        await row('Jev').click();
        await expect(page.locator('.cpm-library [data-key="create-decision"], .cpm-library [data-key="create-adaptive"]')).toHaveCount(0);
        await page.getByRole('tab', { name: 'Connection' }).click();
        await expect(page.locator('.cpm-detail .cpm-problem')).toContainText('Enable the Decision Models extension');
    } finally {
        await page.evaluate((list) => { SillyTavern.getContext().extensionSettings.disabledExtensions = list; }, disabledExtensions);
        await page.locator('.cpm-library input[type="search"]').fill('');
    }
});

test('a profile with a stack shows its parts, and every setting names where it comes from', async () => {
    await row('Scene').click();
    await page.getByRole('tab', { name: 'Stack' }).click();
    const detail = page.locator('.cpm-detail');
    await expect(detail.locator('.cpm-entry', { hasText: 'Missing profile' })).toContainText('Missing');
    await expect(detail.locator('.cpm-entry', { hasText: 'Style' })).toContainText('Active');
    await expect(detail.locator('.cpm-entry', { hasText: 'Connection of "Fast"' })).toContainText('3 of 4 active');

    await page.getByRole('tab', { name: 'Settings' }).click();
    const reply = detail.locator('.cpm-value', { hasText: 'Start Reply With' });
    await expect(reply).toContainText('From: Style');
    await expect(reply).toContainText('from Own settings');
    await expect(detail.locator('.cpm-value', { hasText: /From: Connection of "Fast"/ })).toHaveCount(3);
    await expect(detail, 'the preset and formatting of the other profile stay there').not.toContainText('FAST');

    await expect(page.locator('.cpm-popup .cpm-hero'), 'all of it is used').not.toContainText('only loads the own settings');
    await expect(page.getByRole('button', { name: 'Next reply only' })).toBeVisible();

    await row('Style').click();
    await page.getByRole('tab', { name: 'Usage' }).click();
    await expect(detail.locator('.cpm-usage')).toContainText('Scene');
});

test('a plain profile can get a stack, and a kind of a newer version cannot be used or lost', async () => {
    await row('Fast').click();
    await expect(page.getByRole('tab')).toHaveText(['Stack', 'Settings', 'Compare', 'Usage']);
    await page.getByRole('tab', { name: 'Stack' }).click();
    await expect(page.locator('.cpm-stack .cpm-row-name')).toHaveText(['Own settings']);
    await expect(page.getByRole('button', { name: 'Add to stack' })).toBeVisible();
    await row('From tomorrow').click();
    await expect(page.getByRole('tab')).toHaveText(['Usage']);
    await expect(page.getByRole('button', { name: 'Use profile' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Duplicate this profile' })).toHaveCount(0);
    expect(await saved('From tomorrow')).toEqual(PROFILES.at(-1));
});

test('an adaptive profile is created, checked and used for all chats without a request', async () => {
    const asked = await mockDecisionServer(page, () => ({ type: 'choice', choice: 'Fast' }));
    await page.getByRole('button', { name: 'New adaptive profile' }).click();
    await dialog().getByLabel('Name', { exact: true }).fill('Story');
    await dialog().getByRole('checkbox', { name: /Fast/ }).check();
    await dialog().getByRole('checkbox', { name: /Quality/ }).check();
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(dialog().locator('.cpm-problem'), 'the form stays open').toContainText('"Quality" needs a description');
    await dialog().getByLabel('When to use it here').last().fill('Important scenes');
    await dialog().getByRole('button', { name: 'Save' }).click();

    await expect(page.locator('.cpm-name')).toHaveText('Story');
    expect((await saved('Story')).candidates).toEqual([{ profileId: 'fast', description: '' }, { profileId: 'quality', description: 'Important scenes' }]);
    expect((await saved('Quality')).description, 'the description is only for this adaptive profile').toBeUndefined();

    await page.getByRole('button', { name: 'Check availability' }).click();
    await expect(page.locator('.cpm-detail .cpm-entry-status')).toHaveText(['Available', 'Available']);
    await page.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(page.locator('.cpm-route-use')).toContainText('In use: All chats');
    expect(asked, 'nothing was sent').toHaveLength(0);

    await page.getByRole('button', { name: 'Ask the decision model' }).click();
    await expect(dialog()).toContainText('decisions.example');
    await page.keyboard.press('Escape');
    expect(asked, 'nothing is sent without a yes').toHaveLength(0);
    await page.getByRole('button', { name: 'Ask the decision model' }).click();
    await dialog().getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.cpm-detail')).toContainText('The decision model chose "Fast"');
    expect(asked).toHaveLength(1);

    await row('Fast').click();
    await page.getByRole('tab', { name: 'Usage' }).click();
    await expect(page.locator('.cpm-usage')).toContainText('Story');
});

test('classes keep the order in which their connections are tried', async () => {
    await page.getByRole('button', { name: 'New adaptive profile' }).click();
    await dialog().getByLabel('Name', { exact: true }).fill('Classes');
    await dialog().getByRole('checkbox', { name: /Fast/ }).check();
    await dialog().getByRole('checkbox', { name: /Quality/ }).check();
    await dialog().getByRole('button', { name: 'Add class' }).click();
    const group = dialog().getByRole('group', { name: 'Class 1' });
    await group.getByLabel('Name').fill('Deep');
    await group.getByLabel('When to use it').fill('Long scenes');
    await group.getByRole('combobox').selectOption({ label: 'Fast' });
    await group.getByRole('combobox').selectOption({ label: 'Quality' });
    await group.getByRole('button', { name: 'Move "Quality" up' }).click();
    await dialog().getByLabel('Fallback').selectOption({ label: 'Use Fast' });
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.cpm-name')).toHaveText('Classes');
    expect(await saved('Classes')).toMatchObject({ fallbackProfileId: 'fast', classes: [{ name: 'Deep', description: 'Long scenes', profileIds: ['quality', 'fast'] }] });
});

test('a decision model is edited and deleted, after showing what uses it', async () => {
    await row('Jev').click();
    await expect(page.getByRole('button', { name: 'Use profile' })).toHaveCount(0);
    await page.getByRole('button', { name: 'New decision model' }).click();
    await expect(dialog().getByLabel('Service')).toBeFocused();
    await dialog().getByLabel('Service').selectOption('Other server (System One)');
    await dialog().getByLabel('Name', { exact: true }).fill('Second');
    await dialog().getByLabel('Address').fill('not an address');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(dialog().getByRole('alert').locator('div')).toHaveCount(2);
    await dialog().getByLabel('Address').fill('https://decisions.example/v1/systemone');
    await dialog().getByLabel('Model Name').fill('jev-2');
    await dialog().getByText('Limits of this server').click();
    await dialog().getByLabel('Questions per request').fill('4');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.cpm-name')).toHaveText('Second');
    await expect(page.getByRole('button', { name: 'Edit this profile' })).toBeFocused();
    expect(await saved('Second')).toMatchObject({ kind: 'decision', protocol: 'systemone', model: 'jev-2', limits: { questions: 4 } });

    const id = (await saved('Second')).id;
    await page.evaluate(id => { SillyTavern.getContext().extensionSettings.decisionModels.worldInfo.profileId = id; }, id);
    await page.getByRole('button', { name: 'Delete this profile' }).click();
    await expect(dialog()).toContainText('World Info conditions');
    await dialog().getByRole('button', { name: 'Delete' }).click();
    await expect(row('Second')).toHaveCount(0);
    await page.evaluate(() => { SillyTavern.getContext().extensionSettings.decisionModels.worldInfo.profileId = ''; });
});

test('a decision model of OpenAI needs no address, and an older one keeps its type', async () => {
    await page.getByRole('button', { name: 'New decision model' }).click();
    await dialog().getByLabel('Name', { exact: true }).fill('Luna');
    await dialog().getByLabel('Service').selectOption('OpenAI');
    await expect(dialog().getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('gpt-6-luna');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.cpm-name')).toHaveText('Luna');
    await expect(page.locator('.cpm-detail .manage-api-keys')).toHaveAttribute('data-key', 'api_key_openai');
    expect(await saved('Luna')).toMatchObject({ protocol: 'openai', url: 'https://api.openai.com/v1/decisions', model: 'gpt-6-luna' });

    await row('Jev').click();
    await page.getByRole('button', { name: 'Edit this profile' }).click();
    await expect(dialog().getByLabel('Service')).toHaveValue(/^(jev|other:systemone)$/);
});

test('a copy and an imported file arrive in the old dropdown too, without keys', async () => {
    const options = () => page.locator('#connection_profiles option').allTextContents();
    await row('Fast').click();
    await page.getByRole('button', { name: 'Duplicate this profile' }).click();
    await expect(page.locator('.cpm-name')).not.toHaveText('Fast');
    const copy = await page.locator('.cpm-name').textContent();
    expect(await options()).toContain(copy);

    await page.getByRole('button', { name: 'Edit description' }).click();
    await dialog().getByRole('textbox').fill('Only for tests');
    await dialog().getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.cpm-description')).toHaveText('Only for tests');

    await page.getByRole('button', { name: 'Export profiles' }).click();
    const [file] = await Promise.all([page.waitForEvent('download'), dialog().getByRole('button', { name: 'Export' }).click()]);
    const path = await file.path();
    expect(await readFile(path, 'utf8')).not.toContain('openai-key');

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Import profiles' }).click()]);
    await chooser.setFiles(path);
    await expect(page.locator('.toast-success')).toContainText('Imported profiles: 1');
    await expect(page.locator('.cpm-name')).not.toHaveText(copy);
    const imported = await page.locator('.cpm-name').textContent();
    expect(await options()).toContain(imported);
    expect((await saved(imported))['secret-id']).toBeUndefined();

    const [again] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Import profiles' }).click()]);
    await again.setFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('not json') });
    await expect(page.locator('.toast-error')).toContainText('Invalid JSON file');
});

test.describe('swipes', () => {
    /** @type {any[]} */
    let written;

    test.beforeAll(async () => {
        avatars = await createCharacters(page, [{ name: 'Mira', first_mes: 'Welcome.' }]);
        await page.evaluate(async avatar => {
            const { characters, selectCharacterById } = await import('./script.js');
            await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
        }, avatars[0]);
        written = await mockWriter(page, (_, index) => `Reply ${index}.`);
        await page.evaluate(() => { void SillyTavern.getContext().executeSlashCommandsWithOptions('/send Hello. | /trigger'); });
        await expect.poll(() => page.evaluate(() => SillyTavern.getContext().chat.at(-1).mes)).toBe('Reply 0.');
    });

    const settings = () => page.evaluate(async () => JSON.stringify([(await import('./scripts/openai.js')).oai_settings, SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile]));
    const isIdle = () => page.waitForFunction(() => document.body.dataset.generating !== 'true' && SillyTavern.getContext().swipe.isAllowed());
    const openAction = async () => {
        await isIdle();
        const message = page.locator('#chat .last_mes');
        if (await message.locator('.extraMesButtonsHint').isVisible()) await message.locator('.extraMesButtonsHint').click();
        await message.locator('[data-action-id="connection-profiles:swipe-with"]').click();
    };

    test('one swipe is written by another connection, and nothing is selected for it', async () => {
        await closeManager();
        const before = await settings();
        await openAction();
        await expect(dialog().locator('.cpm-swipes')).toContainText('writer-test-model');
        await expect(dialog().locator('.cpm-row', { hasText: 'Scene' }), 'a profile with a stack can write too').toBeVisible();
        await dialog().locator('.cpm-row', { hasText: 'Quality' }).click();
        await expect.poll(() => page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipes)).toEqual(['Reply 0.', 'Reply 1.']);
        await isIdle();
        expect(written.at(-1)).toMatchObject({ chat_completion_source: 'claude', model: 'claude-sonnet-4-5', secret_id: 'claude-key' });
        expect(await settings()).toBe(before);

        await openAction();
        await expect(dialog().locator('.cpm-swipes [aria-current]')).toContainText('Quality claude-sonnet-4-5 · Selected manually');
        await page.keyboard.press('Escape');
        expect(await page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipes.length), 'closing the window writes nothing').toBe(2);
    });

    test('a connection that cannot write says why, and leaves the message and the next reply alone', async () => {
        await closeManager();
        await page.evaluate(async () => { (await import('./scripts/secrets.js')).secret_state.api_key_claude = []; });
        const count = written.length;
        const message = await page.evaluate(() => JSON.stringify(SillyTavern.getContext().chat.at(-1)));
        await openAction();
        await dialog().locator('.cpm-row', { hasText: 'Quality' }).click();
        await expect(page.locator('.toast-error')).toContainText('key');
        expect(written).toHaveLength(count);
        expect(await page.evaluate(() => JSON.stringify(SillyTavern.getContext().chat.at(-1)))).toBe(message);
        expect(await page.evaluate(async () => (await import('./scripts/extensions/decision-models/routing.js')).getPinnedProfileId())).toBe('');
    });

    test('a profile chosen for the next reply is shown with a way back', async () => {
        await row('Fast').click();
        await page.getByRole('button', { name: 'Next reply only' }).click();
        await expect(page.getByRole('button', { name: 'Next reply only' })).toHaveAttribute('aria-pressed', 'true');
        await closeManager();
        await expect(page.locator('#connection_profile_quick')).toContainText('Next reply: Fast');
        await page.evaluate(() => document.querySelector('[data-key="unpin"]').click());
        await expect(page.locator('#connection_profile_quick')).not.toContainText('Next reply');
    });

    test('an adaptive profile is used where it was chosen, and can be off in one chat', async () => {
        await page.evaluate(() => {
            const context = SillyTavern.getContext();
            const jev = context.extensionSettings.connectionManager.profiles.find(x => x.name === 'Jev');
            context.extensionSettings.connectionManager.profiles.push({ id: 'story', kind: 'adaptive', name: 'Story', decisionProfileId: jev.id, routingInstruction: '', fallbackProfileId: '', candidates: [{ profileId: 'fast', description: '' }, { profileId: 'quality', description: 'Important' }], classes: [] });
        });
        await page.getByRole('searchbox', { name: 'Search profiles' }).fill('Story');
        await row('Story').click();
        await expect(page.getByLabel('Use in', { exact: true }).locator('option'), 'no group is open').toHaveText(['All chats', 'This character', 'This chat']);
        await page.getByLabel('Use in', { exact: true }).selectOption('This character');
        await page.getByRole('button', { name: 'Enable', exact: true }).click();
        await expect(page.locator('.cpm-route-use')).toContainText('In use: This character');
        await closeManager();
        await expect(page.locator('#connection_profile_quick')).toContainText('Story chooses the profile for each reply');

        await page.evaluate(() => document.querySelector('[data-key="manage"]').click());
        await row('Story').click();
        await page.getByRole('button', { name: 'Disable for this chat' }).click();
        await expect(page.locator('.cpm-route-use')).not.toContainText('In use');
        await page.getByLabel('Use in', { exact: true }).selectOption('All chats');
        await page.getByRole('button', { name: 'Enable', exact: true }).click();
        await expect(page.locator('.toast-info')).toContainText('this chat has its own setting');
        await page.getByLabel('Use in', { exact: true }).selectOption('This chat');
        await page.getByRole('button', { name: 'Enable', exact: true }).click();
        await page.getByRole('button', { name: 'Disable', exact: true }).click();
        await expect(page.locator('.cpm-route-use'), 'the character is asked again').toContainText('In use: This character');
        await page.getByRole('searchbox', { name: 'Search profiles' }).fill('');
    });

    test('the action is only offered on the last reply', async () => {
        await closeManager();
        const shown = await page.evaluate(() => [...document.querySelectorAll('#chat [data-action-id="connection-profiles:swipe-with"]')].map(x => getComputedStyle(x).display !== 'none'));
        expect(shown).toEqual([false, false, true]);
    });
});
