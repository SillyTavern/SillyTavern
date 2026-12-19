import { expect, test } from '@playwright/test';
import { createCharacters, deleteTestData, mockDecisionServer, mockWriter, run } from './decision-test-utils.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * The Connection Manager and Decision Models can each be switched off in the list of extensions. Everything else has to work in each combination,
 * also with saved profiles that use both.
 */

const base = { mode: 'cc', exclude: [] };
const PROFILES = [
    { ...base, id: 'story', name: 'Story', api: 'custom', model: 'story-model', preset: 'Default', stack: [{ id: 'on-calm', profileId: 'calm' }, { id: 'on-mood', profileId: 'mood' }] },
    { ...base, id: 'quick', name: 'Quick', api: 'custom', model: 'quick-model', preset: 'Default' },
    { ...base, id: 'calm', name: 'Calm', description: 'Quiet scenes', values: { temperature: 0.25 } },
    { ...base, id: 'wild', name: 'Wild', description: 'Fights', values: { 'top-p': 0.45 } },
    { id: 'jev', kind: 'decision', name: 'Jev', protocol: 'systemone', url: 'https://decisions.example/v1/systemone', model: 'jev-test' },
    { id: 'mood', kind: 'adaptive', name: 'Mood', routingInstruction: 'Which mood fits?', candidates: [{ profileId: 'calm', description: '' }, { profileId: 'wild', description: '' }], classes: [], fallbackProfileId: 'calm' },
    { id: 'route', kind: 'adaptive', name: 'Route', routingInstruction: 'Who writes?', candidates: [{ profileId: 'story', description: 'Long' }, { profileId: 'quick', description: 'Short' }], classes: [], fallbackProfileId: 'quick' },
];
const MANAGER = { selectedProfile: 'story', profiles: PROFILES };
const DECISIONS = { profileId: 'jev', routing: { profileId: 'route' } };

const STATES = [
    { name: 'both on', disabled: [], manager: true, decisions: true },
    { name: 'Decision Models off', disabled: ['decision-models'], manager: true, decisions: false },
    { name: 'Connection Manager off', disabled: ['connection-manager'], manager: false, decisions: true },
    { name: 'both off', disabled: ['connection-manager', 'decision-models'], manager: false, decisions: false },
];

/** @type {string[]} */
let avatars = [];
/** @type {string[]} */
let groupIds = [];
/** @type {string[]} */
let errors = [];

/**
 * @param {import('@playwright/test').Page} page Page
 * @param {string[]} disabledExtensions Extensions that are switched off
 * @param {object} [saved] Other extension settings
 */
async function load(page, disabledExtensions, saved = { connectionManager: MANAGER, decisionModels: DECISIONS }) {
    errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    await page.route('**/api/backends/chat-completions/status', route => route.fulfill({ json: { data: [] } }));
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        delete settings.extension_settings.connectionManager;
        delete settings.extension_settings.decisionModels;
        Object.assign(settings, { firstRun: false, username: 'User' });
        Object.assign(settings.extension_settings, structuredClone(saved), { disabledExtensions });
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
}

test.afterEach(async ({ page }) => {
    await deleteTestData(page, avatars, groupIds);
    avatars = [];
    groupIds = [];
});

for (const { name, disabled, manager, decisions } of STATES) {
    test.describe(`With ${name}`, () => {
        test('every kind of reply is written', async ({ page }) => {
            test.slow();
            const asked = await mockDecisionServer(page, question => {
                const choice = JSON.stringify(question).includes('Which mood') ? 'Wild' : 'Story';
                return { type: 'choice', choice, confidence: 0.9, probabilities: { [choice]: 1 } };
            });
            await load(page, disabled);
            avatars = await createCharacters(page, [{ name: 'Barkeep', first_mes: 'Hello.' }, { name: 'Mira', first_mes: 'Hi.' }]);
            const writes = await mockWriter(page, (_, index) => `Reply ${index}.`);
            await page.evaluate(async () => Object.assign((await import('./scripts/openai.js')).oai_settings, { temp_openai: 0.75, top_p_openai: 0.65 }));
            await run(page, '/go Barkeep');

            /** @type {Record<string, any[]>} */
            const bodies = {};
            const step = async (label, action) => {
                const before = writes.length;
                await action();
                await expect.poll(() => writes.length, label).toBeGreaterThan(before);
                await page.waitForFunction(() => !document.body.dataset.generating);
                bodies[label] = writes.slice(before);
            };
            const setStreaming = value => page.evaluate(async value => { (await import('./scripts/openai.js')).oai_settings.stream_openai = value; }, value);

            await step('send', () => run(page, '/send Good evening. | /trigger await=true'));
            await step('swipe', () => page.evaluate(() => SillyTavern.getContext().swipe.right()));
            await step('regenerate', () => run(page, '/regenerate await=true'));
            await step('continue', () => run(page, '/continue await=true'));
            await step('impersonate', () => run(page, '/impersonate await=true'));
            await page.locator('#send_textarea').fill('');
            await step('quiet', () => run(page, '/gen Summarize'));
            await step('raw', () => run(page, '/genraw Summarize'));
            await setStreaming(true);
            await step('stream', () => run(page, '/send Another one. | /trigger await=true'));
            await setStreaming(false);
            groupIds = [await page.evaluate(async members => {
                const { getCharacters, getRequestHeaders } = await import('./script.js');
                const response = await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name: 'Tavern', members, activation_strategy: 1 }) });
                const { id } = await response.json();
                await getCharacters();
                await (await import('./scripts/group-chats.js')).openGroupById(id);
                return id;
            }, avatars)];
            await step('group', () => run(page, '/send Hello everyone. | /trigger await=true 0'));

            const replies = ['send', 'swipe', 'regenerate', 'continue', 'impersonate', 'stream', 'group'].flatMap(x => bodies[x]);
            const backgrounds = [...bodies.quiet, ...bodies.raw];
            const isRouted = manager && decisions;
            expect(asked.length > 0, 'a decision is only asked if both are on').toBe(isRouted);
            expect(new Set(replies.map(x => x.model))).toEqual(new Set([isRouted ? 'story-model' : 'writer-test-model']));
            expect(replies.filter(x => x.model === 'story-model' && x.top_p !== 0.45), 'the adaptive profile in its stack chose too').toEqual([]);
            const unrouted = [...replies, ...backgrounds].filter(x => x.model === 'writer-test-model');
            expect(new Set(unrouted.map(x => `${x.temperature}/${x.top_p}`)), 'the settings in use stay').toEqual(new Set(['0.75/0.65']));
            expect(new Set(backgrounds.map(x => x.model))).toEqual(new Set(['writer-test-model']));
            await expect(page.locator('#toast-container .toast-error, #toast-container .toast-warning')).toHaveCount(0);
            expect(errors).toEqual([]);
        });

        test('commands, functions for extensions and controls fit', async ({ page }) => {
            const asked = await mockDecisionServer(page, () => ({ type: 'noul', noul: 1 }));
            await load(page, disabled);
            const state = await page.evaluate(async () => {
                const { commands } = (await import('./scripts/slash-commands/SlashCommandParser.js')).SlashCommandParser;
                const { connectionProfiles, decisions } = SillyTavern.getContext();
                const attempt = async work => { try { await work(); return 'done'; } catch (error) { return error.message; } };
                return {
                    managerCommands: ['profile', 'profile-list', 'profile-stack', 'profile-stack-add', 'profile-stack-toggle', 'profile-stack-choose', 'profile-partial', 'profile-connection'].filter(x => Object.hasOwn(commands, x)).length,
                    decisionCommands: ['decide', 'decide-profile', 'decision-model', 'decision-profile', 'decision-info', 'route', 'route-pin'].filter(x => Object.hasOwn(commands, x)).length,
                    sharedCommands: ['profile-description', 'profile-duplicate', 'profile-export', 'profile-import'].filter(x => Object.hasOwn(commands, x)).length,
                    enabled: [connectionProfiles.stack.isEnabled(), decisions.isEnabled()],
                    names: connectionProfiles.list().map(x => x.name),
                    stack: connectionProfiles.stack.get('Story').map(x => x.name),
                    change: await attempt(() => connectionProfiles.stack.setEnabled('Calm', false, { profile: 'Story' })),
                    answer: (await decisions.evaluate({ state: 'Text', questions: { a: { type: 'boolean', instruction: 'Is it?' } } })).status,
                    route: decisions.routing.getActive(),
                    pin: await attempt(() => decisions.routing.pinNextReply('quick')),
                };
            });
            expect(state).toEqual({
                managerCommands: manager ? 8 : 0,
                decisionCommands: decisions ? 7 : 0,
                sharedCommands: manager || decisions ? 4 : 0,
                enabled: [manager, decisions],
                names: ['Calm', 'Jev', 'Mood', 'Quick', 'Route', 'Story', 'Wild'],
                stack: ['Calm', 'Mood'],
                change: manager ? 'done' : 'The Connection Manager is switched off.',
                answer: decisions ? 'complete' : 'failed',
                route: manager && decisions ? { scope: 'global', profileId: 'route' } : null,
                pin: !decisions ? 'The extension "Decision Models" is switched off.' : manager ? 'done' : 'The Connection Manager is switched off.',
            });
            expect(asked).toHaveLength(decisions ? 1 : 0);
            await expect(page.locator('#connection_profiles')).toHaveCount(manager ? 1 : 0);
            await expect(page.locator('#connection_profile_quick')).toHaveCount(manager ? 1 : 0);
            await expect(page.locator('#decision_models_settings')).toHaveCount(decisions ? 1 : 0);
            expect(errors).toEqual([]);
        });

        test('nothing saved is lost, and a new installation starts', async ({ page, context }) => {
            await load(page, disabled);
            const getSaved = target => target.evaluate(() => {
                const { connectionManager, decisionModels } = SillyTavern.getContext().extensionSettings;
                return { connectionManager, decisionModels };
            });
            const saved = await getSaved(page);
            const byId = profiles => profiles.toSorted((a, b) => a.id.localeCompare(b.id));
            expect(byId(saved.connectionManager.profiles)).toEqual(byId(PROFILES));
            expect(saved).toMatchObject({ connectionManager: { selectedProfile: 'story' }, decisionModels: DECISIONS });
            expect(errors).toEqual([]);

            const other = await context.newPage();
            await load(other, disabled, {});
            expect((await getSaved(other)).connectionManager).toEqual({ selectedProfile: '', profiles: [] });
            expect(errors).toEqual([]);
            await other.close();
        });
    });
}
