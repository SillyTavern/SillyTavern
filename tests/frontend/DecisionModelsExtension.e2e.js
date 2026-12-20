import { test, expect } from '@playwright/test';
import { blockSaving, createCharacters, deleteTestData, mockDecisionServer, mockWriter, run, setupDecisions } from './decision-test-utils.js';
import { testSetup } from './frontent-test-utils.js';

const OPENAI_URL = 'https://api.openai.com/v1/decisions';

/**
 * @param {import('@playwright/test').Page} page Page
 * @returns {Promise<any[]>} Saved connection profiles of all kinds
 */
const getSavedProfiles = page => page.evaluate(() => structuredClone(SillyTavern.getContext().extensionSettings.connectionManager.profiles));

/**
 * Loads SillyTavern as if these extension settings were saved. Nothing is saved for the next test.
 * @param {import('@playwright/test').Page} page Page
 * @param {object} extensionSettings Extension settings to add
 */
async function loadWithSettings(page, extensionSettings) {
    await blockSaving(page);
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        // A new account would wait behind the welcome dialog, with the app only partly started
        settings.firstRun = false;
        settings.username = 'User';
        settings.extension_settings = {
            ...settings.extension_settings,
            connectionManager: {
                selectedProfile: null,
                profiles: [
                    { id: 'judge', kind: 'decision', name: 'Jev', protocol: 'systemone', url: 'https://decisions.example/v1/systemone', model: 'jev-test' },
                    { id: 'writer', name: 'Writer', mode: 'cc', exclude: [], 'decision-profile': 'judge' },
                    { id: 'route', kind: 'adaptive', name: 'Route', candidates: [{ profileId: 'writer', description: 'All' }], classes: [] },
                ],
            },
            decisionModels: { profileId: 'judge', worldInfo: { threshold: 0.8, maxRequests: 7 }, routing: { profileId: 'route' } },
            ...extensionSettings,
        };
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(x => x.remove()));
}

test('saved settings are shown after a reload', async ({ page }) => {
    await loadWithSettings(page, {});
    await expect(page.locator('#decision_models_profile option:checked')).toHaveText('Jev');
    await expect(page.locator('#world_info_decision_threshold')).toHaveValue('80');
    await expect(page.locator('#world_info_decision_max_requests')).toHaveValue('7');
    expect(await page.evaluate(() => SillyTavern.getContext().decisions.routing.getActive())).toEqual({ scope: 'global', profileId: 'route' });
});

test.describe('Decision model', () => {
    test.beforeEach(setupDecisions);

    test('one command sets the API and the model, and uses a saved connection again', async ({ page }) => {
        expect(await run(page, '/decision-model')).toBe('jev-test');
        expect(await run(page, '/decision-model api=openai')).toBe('gpt-6-luna');
        expect(await run(page, '/decision-model gpt-6-luna-mini')).toBe('gpt-6-luna-mini');
        expect(await run(page, '/decision-model api=OpenAI gpt-6-luna')).toBe('gpt-6-luna');
        expect(await run(page, '/decision-model api=https://decisions.example/v1/systemone jev-test || /decision-profile')).toBe('Jev');
        expect((await getSavedProfiles(page)).map(x => [x.name, x.protocol, x.url, x.model])).toEqual([
            ['Jev', 'systemone', 'https://decisions.example/v1/systemone', 'jev-test'],
            ['OpenAI gpt-6-luna', 'openai', OPENAI_URL, 'gpt-6-luna'],
            ['OpenAI gpt-6-luna-mini', 'openai', OPENAI_URL, 'gpt-6-luna-mini'],
        ]);

        // Nothing is guessed, and a wrong value changes nothing
        expect(await run(page, '/decision-model quiet=true api=unknown some-model')).toBe('');
        expect(await run(page, '/decision-profile')).toBe('Jev');
        expect(await run(page, '/decision-model <None>')).toBe('');
        expect(await run(page, '/decision-model quiet=true gpt-6-luna')).toBe('');
        expect(await getSavedProfiles(page)).toHaveLength(3);
    });

    test('a connection profile saves it and switches it', async ({ page }) => {
        await run(page, '/api openai');
        await run(page, '/profile-create Before || /decision-model api=openai || /profile-create Second');
        expect(await run(page, '/profile await=true timeout=0 Before || /decision-profile')).toBe('Jev');
        expect(await run(page, '/profile await=true timeout=0 Second || /decision-profile')).toBe('OpenAI gpt-6-luna');

        // It follows the id, not the name
        await run(page, '/decision-profile <None>');
        await page.evaluate(async () => {
            const { connectionProfiles } = SillyTavern.getContext();
            await connectionProfiles.save({ id: connectionProfiles.list().find(x => x.name === 'Jev').id, name: 'Judge' });
        });
        expect(await run(page, '/profile await=true timeout=0 Before || /decision-profile')).toBe('Judge');
        await page.locator('#API-status-top .drawer-toggle, #sys-settings-button .drawer-toggle').first().click();
        await page.locator('#view_connection_profile').dispatchEvent('click');
        await expect(page.locator('#connection_profile_details_content')).toContainText(/Decision Model:\s*Judge/);

        // An update without a decision model removes it. Such a profile leaves the current one alone, like profiles from before this feature.
        await run(page, '/decision-profile <None> || /profile-update');
        expect((await getSavedProfiles(page)).find(x => x.name === 'Before')).not.toHaveProperty('decision-profile');
        await run(page, '/profile await=true timeout=0 Second');
        expect(await run(page, '/profile await=true timeout=0 Before || /decision-profile')).toBe('OpenAI gpt-6-luna');
    });

    test('a deleted decision model is reported, and the connection is switched anyway', async ({ page }) => {
        await run(page, '/api openai');
        await run(page, '/profile-create First || /decision-model api=openai || /profile-create Second || /profile-delete Jev');
        expect(await run(page, '/profile await=true timeout=0 First')).toBe('First');
        await expect(page.locator('.toast-warning').last()).toContainText('There is no connection profile');
        expect(await run(page, '/decision-profile')).toBe('OpenAI gpt-6-luna');
    });

    test('can be added, changed, tested and deleted in the settings', async ({ page }) => {
        const requests = await mockDecisionServer(page, () => ({ type: 'noul', noul: 0.9 }));
        await page.route('**/api/provider-request/send', route => route.request().postDataJSON().url === 'http://127.0.0.1:9999/v1/models'
            ? route.fulfill({ headers: { 'X-Provider-Status': '200' }, json: { models: [{ name: 'small', description: 'Fast' }, { name: 'large' }] } })
            : route.fallback());
        await page.locator('#extensions-settings-button .drawer-toggle').click();
        const settings = page.locator('#decision_models_settings');
        await settings.locator('.inline-drawer-toggle').click();
        const select = settings.locator('#decision_models_profile');
        await expect(select.locator('option:checked')).toHaveText('Jev');

        await settings.locator('#decision_models_add').click();
        const popup = page.locator('dialog[open]').filter({ has: page.locator('.decision_models_editor') });
        await expect(popup.getByLabel('API URL')).toBeHidden();
        await expect(popup.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('gpt-6-luna');
        // Jev can list its models, but only with a key
        await popup.getByLabel('Service').selectOption('Jev');
        await expect(popup.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('jev-latest');
        await expect(popup.getByRole('status')).toContainText('Save an API key');
        await popup.getByLabel('Service').selectOption('Custom (System One)');
        await popup.getByLabel('Model Name').fill('local-model');
        await popup.locator('.popup-button-ok').click();
        // Without an address, it stays open with what was typed
        await expect(popup.getByRole('alert')).toContainText('valid http or https URL');
        await expect(popup.getByLabel('Model Name')).toHaveValue('local-model');
        await popup.getByLabel('API URL').fill('http://127.0.0.1:9999/v1/systemone');
        await popup.getByLabel('API URL').blur();
        // This server has a list. What was typed stays selected.
        await expect(popup.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('local-model');
        await expect(popup.getByRole('combobox', { name: 'Model', exact: true }).locator('option')).toHaveText(['local-model', 'small (Fast)', 'large', 'Other model…']);
        await popup.locator('.popup-button-ok').click();
        await expect(popup).toHaveCount(0);
        await expect(select.locator('option:checked')).toHaveText('127.0.0.1:9999 local-model');

        await expect(settings.locator('#decision_models_details')).toHaveText('127.0.0.1:9999: local-model. No API key saved.');

        await settings.locator('#decision_models_edit').click();
        await expect(popup.getByLabel('API URL')).toHaveValue('http://127.0.0.1:9999/v1/systemone');
        await popup.getByRole('combobox', { name: 'Model', exact: true }).selectOption('large');
        await popup.getByLabel('Name', { exact: true }).fill('At home');
        await popup.locator('.popup-button-ok').click();
        await expect(select.locator('option:checked')).toHaveText('At home');
        expect(JSON.parse(await run(page, '/decision-model-list At home'))).toEqual(['small', 'large']);
        expect(await page.evaluate(async () => await SillyTavern.getContext().decisions.listModels())).toEqual([{ id: 'small', description: 'Fast' }, { id: 'large' }]);

        // llama.cpp lists chat models too, and marks those that decide
        await page.route('**/api/provider-request/send', route => route.request().postDataJSON().url === 'http://127.0.0.1:9999/v1/models'
            ? route.fulfill({ headers: { 'X-Provider-Status': '200' }, json: { data: [{ id: 'writer', architecture: { output_modalities: ['text'] } }, { id: 'kev', architecture: { output_modalities: ['decisions'] } }] } })
            : route.fallback());
        expect(await run(page, '/decision-model-list')).toBe('["kev"]');

        await settings.locator('#decision_models_test').click();
        await expect(settings.locator('#decision_models_status')).toContainText('jev-test');
        expect(requests.map(x => [x.url, x.body.model, x.body.state])).toEqual([['http://127.0.0.1:9999/v1/systemone', 'large', 'Rain is falling on the roof.']]);

        await settings.locator('#decision_models_delete').click();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(select.locator('option:checked')).toHaveText('None');
        expect((await getSavedProfiles(page)).map(x => x.name)).toEqual(['Jev']);
    });
});

test.describe('Switched off', () => {
    /** @type {any[]} */
    let requests = [];

    test.beforeEach(async ({ page }) => {
        requests = await mockDecisionServer(page, () => ({ type: 'noul', noul: 1 }));
        await loadWithSettings(page, { disabledExtensions: ['decision-models'] });
    });

    test('there are no commands, settings or answers, and nothing is sent', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { SlashCommandParser } = await import('./scripts/slash-commands/SlashCommandParser.js');
            const { hasGenerationRoute } = await import('./scripts/extensions/decision-models/routing.js');
            const { decisions } = SillyTavern.getContext();
            return {
                commands: ['decide', 'decision-model', 'decision-profile', 'route', 'route-pin', 'profile-save'].filter(x => x in SlashCommandParser.commands),
                enabled: decisions.isEnabled(),
                answer: await decisions.evaluate({ state: 'Text', questions: { a: { type: 'boolean', instruction: 'Is it?' } } }),
                profiles: decisions.listProfiles(),
                supported: decisions.getCapabilities().supported,
                routed: hasGenerationRoute('normal'),
                activeRoute: decisions.routing.getActive(),
            };
        });
        expect(result).toMatchObject({ commands: [], enabled: false, profiles: [], supported: false, routed: false, activeRoute: null });
        expect(result.answer).toMatchObject({ status: 'failed', error: { code: 'disabled' }, answers: { a: { status: 'error' } } });
        await expect(page.locator('#decision_models_settings')).toHaveCount(0);
        for (const selector of ['#world_info_decision_settings', '#entry_edit_template select[name="entryStateSelector"] option[value="decision"]', '#expression_api option[value="4"]']) {
            expect(await page.locator(selector).evaluate(x => x.style.display), selector).toBe('none');
        }
        expect(requests).toHaveLength(0);
    });

    test('World Info entries go by their keywords', async ({ page }) => {
        const contents = await page.evaluate(async () => {
            const { eventSource, event_types } = await import('./scripts/events.js');
            const { checkWorldInfo, newWorldInfoEntryTemplate, updateWorldInfoSettings } = await import('./scripts/world-info.js');
            updateWorldInfoSettings({ world_info_depth: 2, world_info_recursive: false, world_info_min_activations: 0 });
            eventSource.once(event_types.WORLDINFO_ENTRIES_LOADED, ({ globalLore }) => {
                const entries = [
                    { decisionMode: 'decision', key: ['castle'], decisionCondition: 'Is it night?' },
                    { decisionMode: 'keywordAndDecision', key: ['castle'], decisionCondition: 'Is it night?' },
                    { decisionMode: 'decision', key: [], decisionCondition: 'Is it night?' },
                    { decisionMode: 'keywordOrDecision', key: ['harbor'], decisionCondition: 'Is it night?' },
                ];
                globalLore.push(...entries.map((x, uid) => ({ ...structuredClone(newWorldInfoEntryTemplate), world: 'Book', uid, order: 100 - uid, content: `Entry ${uid}`, ...x })));
            });
            const result = await checkWorldInfo(['Alice: We reach the castle.'], 8192, false);
            return Array.from(result.allActivatedEntries, x => x.content);
        });
        expect(contents).toEqual(['Entry 0', 'Entry 1']);
        expect(requests).toHaveLength(0);
    });

    test('expressions use the fallback, and quick replies with a condition do not run', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { getExpressionLabel } = await import('./scripts/extensions/expressions/index.js');
            const { AutoExecuteHandler } = await import('./scripts/extensions/quick-reply/src/AutoExecuteHandler.js');
            const { extensionSettings } = SillyTavern.getContext();
            extensionSettings.expressions.fallback_expression = 'neutral';
            const ran = [];
            const create = (label, condition) => ({ label, condition, execute: async () => ran.push(label) });
            const handler = new AutoExecuteHandler(/** @type {any} */ ({ isEnabled: true }));
            await handler.performAutoExecute(/** @type {any} */ ([create('plain', ''), create('conditional', 'Is it night?')]), () => []);
            return { label: await getExpressionLabel('She laughs.', 4), ran };
        });
        expect(result).toEqual({ label: 'neutral', ran: ['plain'] });
        expect(requests).toHaveLength(0);
    });

    test('groups use their fallback order without a message, and the selected connection writes', async ({ page }) => {
        const writes = await mockWriter(page, () => 'Hello.');
        const avatars = await createCharacters(page, ['Barkeep', 'Mira'].map(name => ({ name })));
        const groupId = await page.evaluate(async avatars => {
            const { getCharacters, getRequestHeaders } = await import('./script.js');
            const { openGroupById } = await import('./scripts/group-chats.js');
            const response = await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name: 'Tavern', members: avatars, activation_strategy: 4 }) });
            const { id } = await response.json();
            await getCharacters();
            await openGroupById(id);
            Object.assign(SillyTavern.getContext().groups.find(x => x.id === id), { decision_fallback: 1 });
            return id;
        }, avatars);
        try {
            await page.locator('#send_textarea').fill('Good evening.');
            await page.locator('#send_but').click();
            await expect.poll(() => page.evaluate(() => SillyTavern.getContext().chat.slice(-3).map(x => x.name))).toEqual(['User', 'Barkeep', 'Mira']);
            expect(writes.map(x => x.model)).toEqual(['writer-test-model', 'writer-test-model']);
            await expect(page.locator('.toast-warning')).toHaveCount(0);
            expect(requests).toHaveLength(0);
        } finally {
            await deleteTestData(page, avatars, [groupId]);
        }
    });

    test('connection profiles work, and keep their decision model', async ({ page }) => {
        await run(page, '/api openai');
        expect(await run(page, '/profile await=true timeout=0 Writer')).toBe('Writer');
        await run(page, '/profile-update');
        await run(page, '/profile-create New');
        const profiles = await getSavedProfiles(page);
        expect(profiles.map(x => x.name).sort()).toEqual(['Jev', 'New', 'Route', 'Writer']);
        expect(profiles.find(x => x.name === 'Writer')).toMatchObject({ api: expect.any(String), 'decision-profile': 'judge' });
        expect(profiles.find(x => x.name === 'New')).not.toHaveProperty('decision-profile');
        expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.decisionModels.profileId)).toBe('judge');
    });
});
