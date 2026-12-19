import { expect, test } from '@playwright/test';
import { createCharacters, deleteTestData, mockDecisionServer, mockWriter, run, setupDecisions } from './decision-test-utils.js';

/** Loading a profile together with its stack, changing the stack while it is in use, and writing replies with what a decision model chooses for it. */

const choose = name => ({ type: 'choice', choice: name, confidence: 0.9, probabilities: { [name]: 1 } });
const base = { mode: 'cc', exclude: [] };
const STORY = { ...base, id: 'story', name: 'Story', api: 'openai', model: 'gpt-4o', preset: 'Story preset', 'secret-id': 'openai-key', proxy: 'None', 'stop-strings': '["MINE"]' };
const PARTIALS = [
    { ...base, id: 'calm', name: 'Calm', description: 'Quiet scenes', values: { temperature: 0.2 } },
    { ...base, id: 'wild', name: 'Wild', description: 'Fights and chases', values: { temperature: 1.1, 'top-p': 0.8 } },
    { ...base, id: 'stop', name: 'Stop', 'stop-strings': '["PARTIAL"]' },
    { ...base, id: 'claude', name: 'Claude', description: 'Important scenes', api: 'claude', model: 'claude-sonnet-4-5', 'secret-id': 'claude-key', proxy: 'None' },
    { ...base, id: 'mini', name: 'Mini', description: 'Small talk', model: 'gpt-4o-mini' },
];
const MOOD = { id: 'mood', name: 'Mood', kind: 'adaptive', decisionProfileId: '', routingInstruction: 'Which mood fits?', fallbackProfileId: 'calm', candidates: [{ profileId: 'calm', description: '' }, { profileId: 'wild', description: '' }], classes: [] };
const MODEL = { ...MOOD, id: 'model', name: 'Model', routingInstruction: 'Which model fits?', fallbackProfileId: 'mini', candidates: [{ profileId: 'mini', description: '' }, { profileId: 'claude', description: '' }] };
const stacked = (...ids) => ids.map(id => ({ id: `on-${id}`, profileId: id }));
const off = (...ids) => stacked(...ids).map(x => ({ ...x, enabled: false }));

/** @type {string[]} */
let avatars = [];

/**
 * @param {import('@playwright/test').Page} page Page
 * @param {object[]} profiles Profiles to add
 */
async function addProfiles(page, profiles) {
    await page.evaluate(async profiles => {
        const { openai_settings, openai_setting_names, proxies } = await import('./scripts/openai.js');
        openai_setting_names['Story preset'] = openai_settings.push({ temperature: 0.6, top_p: 0.95, openai_max_context: 16000, openai_max_tokens: 333, stream_openai: false }) - 1;
        $('#settings_preset_openai').append(new Option('Story preset', String(openai_setting_names['Story preset'])));
        await (await import('./scripts/secrets.js')).readSecretState();
        if (!proxies.some(x => x.name === 'None')) proxies.push({ name: 'None', url: '', password: '' });
        SillyTavern.getContext().extensionSettings.connectionManager.profiles.push(...profiles);
        $('#connection_profiles').append(profiles.filter(x => !x.kind).map(x => new Option(x.name, x.id)));
    }, profiles);
}

const getLive = page => page.evaluate(async () => {
    const { oai_settings } = await import('./scripts/openai.js');
    const { power_user } = await import('./scripts/power-user.js');
    return { source: oai_settings.chat_completion_source, model: oai_settings[`${oai_settings.chat_completion_source}_model`], preset: oai_settings.preset_settings_openai, temperature: oai_settings.temp_openai, topP: oai_settings.top_p_openai, stop: power_user.custom_stopping_strings };
});
const operate = (page, name, ...args) => page.evaluate(async ([name, args]) => {
    const { drawerOperations } = await import('./scripts/extensions/connection-manager/manager/operations.js');
    await drawerOperations[name](...args);
}, [name, args]);
const setValue = (page, selector, value) => page.evaluate(([selector, value]) => { $(selector).val(value).trigger('input'); }, [selector, value]);
const getProfile = (page, id) => page.evaluate(id => structuredClone(SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.id === id)), id);

test.beforeEach(async ({ page }) => {
    await setupDecisions({ page });
    const keys = { api_key_openai: [{ id: 'openai-key', value: '***', label: 'A', active: true }], api_key_claude: [{ id: 'claude-key', value: '***', label: 'B', active: true }] };
    await page.route('**/api/secrets/read', route => route.fulfill({ json: keys }));
    await page.route('**/api/secrets/rotate', route => route.fulfill({ status: 204 }));
    await page.route('**/api/backends/chat-completions/status', route => route.fulfill({ json: { data: [] } }));
});
test.afterEach(async ({ page }) => {
    await deleteTestData(page, avatars);
    avatars = [];
});

test.describe('The settings in use', () => {
    test.beforeEach(async ({ page }) => {
        await page.evaluate(async () => {
            $('#main_api').val('openai');
            (await import('./script.js')).changeMainAPI('openai');
        });
    });

    test('a profile is loaded with its stack, and a part can be turned off and on again', async ({ page }) => {
        await addProfiles(page, [{ ...STORY, stack: [...stacked('calm'), ...off('stop', 'claude')] }, { ...STORY, id: 'plain', name: 'Plain' }, ...PARTIALS]);
        await run(page, '/profile timeout=0 Story');
        const loaded = { source: 'openai', model: 'gpt-4o', preset: 'Story preset', temperature: 0.2, topP: 0.95, stop: '["MINE"]' };
        expect(await getLive(page)).toEqual(loaded);

        await operate(page, 'setEnabled', 'story/on-calm', false);
        expect(await getLive(page), 'the value of the preset is back').toEqual({ ...loaded, temperature: 0.6 });

        await setValue(page, '#top_p_openai', 0.5);
        await operate(page, 'setEnabled', 'story/on-calm', true);
        await operate(page, 'setEnabled', 'story/on-stop', true);
        expect(await getLive(page), 'a manual change stays').toEqual({ ...loaded, topP: 0.5, stop: '["PARTIAL"]' });

        await operate(page, 'setEnabled', 'story/on-claude', true);
        expect(await getLive(page)).toEqual({ ...loaded, source: 'claude', model: 'claude-sonnet-4-5', topP: 0.5, stop: '["PARTIAL"]' });
        await operate(page, 'setEnabled', 'story/on-claude', false);
        await operate(page, 'setEnabled', 'story/on-stop', false);
        expect(await getLive(page)).toEqual({ ...loaded, topP: 0.5 });

        await operate(page, 'stackForNow', 'wild');
        expect(await getLive(page)).toEqual({ ...loaded, temperature: 1.1, topP: 0.8 });
        await run(page, '/profile timeout=0 Story');
        expect(await getLive(page), 'loading it again drops what was on top, but not the manual change below').toEqual({ ...loaded, topP: 0.5 });

        await run(page, '/profile timeout=0 Plain');
        expect(await getLive(page), 'a profile without a stack does not inherit anything').toEqual({ ...loaded, temperature: 0.6, topP: 0.5 });
        expect((await getProfile(page, 'story')).stack).toEqual([...stacked('calm'), ...off('stop', 'claude')]);
    });

    test('something on top for now works without a profile, and goes back to what was there', async ({ page }) => {
        await addProfiles(page, [STORY, ...PARTIALS]);
        await setValue(page, '#temp_openai', 0.9);
        const before = await getLive(page);
        await operate(page, 'stackForNow', 'calm');
        expect(await getLive(page)).toEqual({ ...before, temperature: 0.2 });
        const path = await page.evaluate(async () => `live/${(await import('./scripts/connection-profiles/composition-store.js')).getLiveLayers().stack[0].id}`);
        await operate(page, 'setEnabled', path, false);
        expect(await getLive(page)).toEqual(before);
    });

    test('a change that fails leaves everything as it was', async ({ page }) => {
        await addProfiles(page, [{ ...STORY, stack: off('both') }, { ...PARTIALS[0], id: 'both', name: 'Both', 'stop-strings': '["PARTIAL"]', api: 'gone-api' }]);
        await run(page, '/profile timeout=0 Story');
        await setValue(page, '#top_p_openai', 0.5);
        const before = await getLive(page);
        await expect(operate(page, 'setEnabled', 'story/on-both', true)).rejects.toThrow('Unknown API');
        expect(await getLive(page)).toEqual(before);
        expect(await page.evaluate(async () => (await import('./scripts/connection-profiles/composition-store.js')).getLiveLayers().enabled ?? {}), 'it is shown as turned off').toEqual({});

        await page.evaluate(() => {
            const { commands } = SillyTavern.getContext().SlashCommandParser;
            const { profiles } = SillyTavern.getContext().extensionSettings.connectionManager;
            Object.assign(profiles.find(x => x.id === 'both'), { api: 'claude', model: 'claude-sonnet-4-5', 'secret-id': 'claude-key' });
            const { callback } = commands['stop-strings'];
            commands['stop-strings'].callback = (args, value) => { if (value === '["PARTIAL"]') throw new Error('Broken on purpose'); return callback(args, value); };
        });
        await expect(operate(page, 'setEnabled', 'story/on-both', true)).rejects.toThrow('Could not apply profile setting stop-strings');
        expect(await getLive(page), 'what was set before the error is taken back').toEqual(before);
    });

    test('a stack with a missing part is refused, and nothing is changed', async ({ page }) => {
        await addProfiles(page, [STORY, { ...STORY, id: 'broken', name: 'Broken', model: 'gpt-other', stack: stacked('gone') }]);
        await run(page, '/profile timeout=0 Story');
        const before = await getLive(page);
        await page.evaluate(() => { $('#connection_profiles').val('broken'); document.getElementById('connection_profiles').dispatchEvent(new Event('change')); });
        await expect(page.locator('.toast-error')).toContainText('"Broken" cannot be used');
        expect(await getLive(page)).toEqual(before);
        await expect(page.locator('#connection_profiles')).toHaveValue('story');
    });

    test('updating the profile keeps the stack apart, and names the profile that sets a changed value', async ({ page }) => {
        const story = { ...STORY, stack: stacked('calm', 'mini') };
        await addProfiles(page, [story, ...PARTIALS]);
        await run(page, '/profile timeout=0 Story');
        await run(page, '/profile-update');
        const own = ({ api, model, preset, values, stack }) => ({ api, model, preset, values, stack });
        expect(own(await getProfile(page, 'story')), 'nothing of the stack is saved here').toEqual(own(story));

        await setValue(page, '#temp_openai', 0.7);
        await run(page, '/stop-strings ["NEW"] | /profile-update');
        expect(await getProfile(page, 'story')).toMatchObject({ ...story, 'stop-strings': '["NEW"]' });
        expect(await getProfile(page, 'story')).not.toHaveProperty('values');
        await expect(page.locator('.toast-warning')).toContainText('Temperature');
        await expect(page.locator('.toast-warning')).toContainText('Calm');
    });
});

test.describe('A decision for each reply', () => {
    const send = async (page, text) => {
        const input = page.locator('#send_textarea');
        await input.fill(text);
        await expect(async () => {
            if (await input.inputValue()) await page.locator('#send_but').click();
            await expect(input).toHaveValue('', { timeout: 500 });
        }).toPass({ timeout: 15000 });
    };
    const getLast = page => page.evaluate(() => structuredClone(SillyTavern.getContext().chat.at(-1)));
    const isIdle = page => page.waitForFunction(() => document.body.dataset.generating !== 'true' && SillyTavern.getContext().swipe.isAllowed());
    const write = async (page, written, text) => {
        const count = written.length;
        await send(page, text);
        await expect.poll(() => written.length).toBe(count + 1);
        await expect.poll(async () => (await getLast(page)).mes).toBe('She smiles.');
        await isIdle(page);
        return written.at(-1);
    };

    /**
     * @param {import('@playwright/test').Page} page Page
     * @param {object[]} profiles Profiles. The first one is selected.
     * @returns {Promise<any[]>} Requests for replies
     */
    async function prepare(page, profiles) {
        avatars = await createCharacters(page, [{ name: 'Mira', description: 'An innkeeper.', first_mes: 'Welcome.' }]);
        await page.evaluate(async avatar => {
            const { characters, selectCharacterById } = await import('./script.js');
            await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
        }, avatars[0]);
        const written = await mockWriter(page, () => 'She smiles.');
        await addProfiles(page, profiles);
        await run(page, `/profile timeout=0 ${profiles[0].name}`);
        await page.evaluate(async () => (await import('./script.js')).setOnlineStatus('Valid'));
        return written;
    }

    test('everything for one decision profile is asked at once, and only this reply changes', async ({ page }) => {
        const written = await prepare(page, [{ ...STORY, stack: stacked('mood', 'model') }, MOOD, MODEL, ...PARTIALS]);
        const asked = await mockDecisionServer(page, question => choose(JSON.stringify(question).includes('Which mood') ? 'Wild' : 'Claude'));
        const before = await getLive(page);
        expect(before, 'the fallbacks are loaded').toMatchObject({ temperature: 0.2, model: 'gpt-4o-mini' });

        const request = await write(page, written, 'The dragon lands!');
        expect(asked).toHaveLength(1);
        expect(Object.keys(asked[0].body.questions)).toHaveLength(2);
        expect(request).toMatchObject({ chat_completion_source: 'claude', model: 'claude-sonnet-4-5', secret_id: 'claude-key', max_tokens: 333, stop: ['MINE'] });
        expect(await getLive(page), 'nothing is selected for it').toEqual(before);
        expect((await getLast(page)).extra.route).toEqual({ profileId: 'story', name: 'Story + Wild + Claude', reason: 'selected', choices: { 'story/on-mood': 'wild', 'story/on-model': 'claude' } });
    });

    test('another decision profile gets a request of its own, and manual changes win', async ({ page }) => {
        const other = { id: 'other', name: 'Other', kind: 'decision', protocol: 'systemone', url: 'https://other.example/v1/systemone', model: 'other' };
        const written = await prepare(page, [{ ...STORY, stack: stacked('mood', 'model') }, MOOD, { ...MODEL, decisionProfileId: 'other' }, other, ...PARTIALS]);
        const asked = await mockDecisionServer(page, question => choose(JSON.stringify(question).includes('Which mood') ? 'Wild' : 'Mini'));
        await setValue(page, '#temp_openai', 0.75);
        expect(await write(page, written, 'Hello.')).toMatchObject({ model: 'gpt-4o-mini', temperature: 0.75, top_p: 0.8 });
        expect(asked.map(x => Object.keys(x.body.questions).length)).toEqual([1, 1]);
    });

    test('without an answer, the fallback writes and the user is told', async ({ page }) => {
        const written = await prepare(page, [{ ...STORY, stack: stacked('mood') }, MOOD, ...PARTIALS]);
        await mockDecisionServer(page, () => ({ type: 'choice', choice: 'Something else', confidence: 1 }));
        expect(await write(page, written, 'Hello.')).toMatchObject({ model: 'gpt-4o', temperature: 0.2 });
        await expect(page.locator('.toast-warning')).toContainText('Mood');
        expect((await getLast(page)).extra.route).toBeUndefined();
    });

    test('a choice by hand, and a switched off part, are not asked', async ({ page }) => {
        const written = await prepare(page, [{ ...STORY, stack: stacked('mood') }, MOOD, ...PARTIALS]);
        const asked = await mockDecisionServer(page, () => choose('Calm'));
        await operate(page, 'setChoice', 'story/on-mood', 'wild');
        expect(await getLive(page)).toMatchObject({ temperature: 1.1, topP: 0.8 });
        expect(await write(page, written, 'Hello.')).toMatchObject({ temperature: 1.1, top_p: 0.8 });
        await operate(page, 'setChoice', 'story/on-mood', '');
        await operate(page, 'setEnabled', 'story/on-mood', false);
        expect(await write(page, written, 'Hello again.')).toMatchObject({ temperature: 0.6, top_p: 0.95 });
        expect(asked).toHaveLength(0);
    });

    test('with Decision Models switched off, the fallback writes and nothing is asked', async ({ page }) => {
        const written = await prepare(page, [{ ...STORY, stack: stacked('mood') }, MOOD, ...PARTIALS]);
        const asked = await mockDecisionServer(page, () => choose('Wild'));
        await page.evaluate(() => { SillyTavern.getContext().extensionSettings.disabledExtensions.push('decision-models'); });
        try {
            expect(await write(page, written, 'Hello.')).toMatchObject({ model: 'gpt-4o', temperature: 0.2 });
        } finally {
            await page.evaluate(() => { const list = SillyTavern.getContext().extensionSettings.disabledExtensions; list.splice(list.indexOf('decision-models'), 1); });
        }
        expect(asked).toHaveLength(0);
    });

    test('a continue and a swipe keep the choice of the reply', async ({ page }) => {
        const written = await prepare(page, [{ ...STORY, stack: stacked('mood') }, MOOD, ...PARTIALS]);
        const asked = await mockDecisionServer(page, () => choose('Wild'));
        await write(page, written, 'The dragon lands!');
        await run(page, '/continue await=true');
        await expect.poll(() => written.length).toBe(2);
        expect(written[1]).toMatchObject({ temperature: 1.1, top_p: 0.8 });
        await isIdle(page);
        await page.evaluate(() => { SillyTavern.getContext().swipe.right(); });
        await expect.poll(() => written.length).toBe(3);
        expect(written[2]).toMatchObject({ temperature: 1.1, top_p: 0.8 });
        expect(asked).toHaveLength(1);
    });

    test('a profile with a stack writes in the background and as the chosen writer', async ({ page }) => {
        const pinned = { ...STORY, id: 'pinned', name: 'Pinned', stack: stacked('mood', 'claude') };
        const written = await prepare(page, [STORY, pinned, MOOD, ...PARTIALS]);
        const asked = await mockDecisionServer(page, () => choose('Wild'));
        await page.evaluate(async () => (await import('./scripts/extensions/shared.js')).ConnectionManagerRequestService.sendRequest('pinned', 'Hi', 50));
        expect(written[0]).toMatchObject({ chat_completion_source: 'claude', model: 'claude-sonnet-4-5', secret_id: 'claude-key', temperature: 0.2 });
        expect(asked, 'a background request never asks').toHaveLength(0);

        await page.evaluate(async () => (await import('./scripts/extensions/decision-models/routing.js')).pinNextReply('pinned'));
        expect(await write(page, written, 'Hello.')).toMatchObject({ chat_completion_source: 'claude', model: 'claude-sonnet-4-5' });
        expect(asked).toHaveLength(1);
        expect((await getLast(page)).extra.route).toMatchObject({ profileId: 'pinned', reason: 'pin', choices: { 'pinned/on-mood': 'wild' } });
    });
});
