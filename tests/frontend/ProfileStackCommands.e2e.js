import { expect, test } from '@playwright/test';
import { deleteTestData, run, setupDecisions } from './decision-test-utils.js';

/** Commands for what is on top of a connection profile, and the same functions for extensions. */

const base = { mode: 'cc', exclude: [] };
const PROFILES = [
    { ...base, id: 'story', name: 'Story', api: 'openai', model: 'gpt-4o', preset: 'Default', stack: [{ id: 'on-calm', profileId: 'calm' }, { id: 'on-mood', profileId: 'mood', enabled: false }] },
    { ...base, id: 'quick', name: 'Quick', api: 'openai', model: 'gpt-4o-mini', preset: 'Default' },
    { ...base, id: 'calm', name: 'Calm', values: { temperature: 0.25 } },
    { ...base, id: 'wild', name: 'Wild', values: { temperature: 1.25, 'top-p': 0.45 } },
    { id: 'mood', kind: 'adaptive', name: 'Mood', routingInstruction: 'Which mood fits?', candidates: [{ profileId: 'calm', description: 'Quiet' }, { profileId: 'wild', description: 'Fights' }], classes: [], fallbackProfileId: 'wild' },
];

const getValues = page => page.evaluate(async () => {
    const { oai_settings } = await import('./scripts/openai.js');
    return [oai_settings.temp_openai, oai_settings.top_p_openai];
});
const getProfile = (page, name) => page.evaluate(name => structuredClone(SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.name === name)), name);
const runJson = async (page, script) => JSON.parse(await run(page, script));

test.beforeEach(async ({ page }) => {
    await setupDecisions({ page });
    await page.route('**/api/backends/chat-completions/status', route => route.fulfill({ json: { data: [] } }));
    await page.evaluate(async profiles => {
        $('#main_api').val('openai');
        (await import('./script.js')).changeMainAPI('openai');
        SillyTavern.getContext().extensionSettings.connectionManager.profiles.push(...profiles);
        $('#connection_profiles').append(profiles.filter(x => !x.kind).map(x => new Option(x.name, x.id)));
        $('#temp_openai').val(0.75).trigger('input');
        $('#top_p_openai').val(0.65).trigger('input');
    }, PROFILES);
});
test.afterEach(async ({ page }) => await deleteTestData(page, []));

test('something is put on top for now, turned off and on, moved and removed', async ({ page }) => {
    expect(await run(page, '/profile-stack')).toBe('[]');
    expect(await run(page, '/profile-stack-add Calm')).toBe('["Calm"]');
    expect(await run(page, '/profile-stack-add Wild')).toBe('["Calm","Wild"]');
    expect(await getValues(page)).toEqual([1.25, 0.45]);
    expect(await run(page, '/profile-stack-move by=-1 Wild')).toBe('["Wild","Calm"]');
    expect(await getValues(page)).toEqual([0.25, 0.45]);
    expect(await run(page, '/profile-stack-toggle Calm')).toBe('false');
    expect(await run(page, '/profile-stack')).toBe('["Wild"]');
    expect(await getValues(page)).toEqual([1.25, 0.45]);
    expect(await run(page, '/profile-stack-add Calm'), 'adding it again turns it on').toBe('["Wild","Calm"]');
    expect(await run(page, '/profile-stack-toggle state=on Calm | /echo {{pipe}} | /profile-stack-toggle state=off Calm')).toBe('false');
    expect(await run(page, '/profile-stack-remove Wild')).toBe('[]');
    expect(await getValues(page), 'what was there before is back').toEqual([0.75, 0.65]);
    expect(await getProfile(page, 'Wild')).toMatchObject(PROFILES[3]);
});

test('a change is only saved if the script says so', async ({ page }) => {
    await run(page, '/profile timeout=0 Story');
    expect(await run(page, '/profile-stack')).toBe('["Calm"]');
    expect((await runJson(page, '/profile-stack return=object')).map(x => [x.path, x.enabled, x.saved])).toEqual([['story/on-calm', true, true], ['story/on-mood', false, true]]);

    expect(await run(page, '/profile-stack-toggle state=off Calm')).toBe('false');
    expect(await run(page, '/profile-stack-add Wild')).toBe('["Wild"]');
    expect((await getProfile(page, 'Story')).stack).toEqual(PROFILES[0].stack);

    expect(await run(page, '/profile-stack-toggle save=true state=off Calm')).toBe('false');
    expect(await run(page, '/profile-stack-add save=true Wild'), 'what is on top for now moves into the profile').toBe('["Wild"]');
    expect((await getProfile(page, 'Story')).stack.map(x => [x.profileId, x.enabled ?? true])).toEqual([['calm', false], ['mood', false], ['wild', true]]);
    expect(await run(page, '/profile-stack-move save=true by=-2 Wild')).toBe('["Wild","Calm","Mood"]');
    await run(page, '/profile timeout=0 Story');
    expect(await run(page, '/profile-stack')).toBe('["Wild"]');
    expect(await run(page, '/profile-stack-remove save=true Wild')).toBe('[]');
    expect((await getProfile(page, 'Story')).stack.map(x => x.profileId)).toEqual(['calm', 'mood']);
});

test('the saved stack of a profile that is not in use can be changed', async ({ page }) => {
    const before = await getValues(page);
    expect(await run(page, '/profile-stack-add profile=Quick Calm')).toBe('["Calm"]');
    expect(await run(page, '/profile-stack-toggle profile=Quick state=off Calm')).toBe('false');
    expect((await getProfile(page, 'Quick')).stack).toEqual([expect.objectContaining({ profileId: 'calm', enabled: false })]);
    expect(await run(page, '/profile-stack-remove profile=Quick Calm')).toBe('[]');
    expect(await getValues(page)).toEqual(before);
    expect(await run(page, '/profile')).toBe('<None>');
});

test('an adaptive profile in the stack can be chosen for by hand', async ({ page }) => {
    await run(page, '/profile timeout=0 Story | /profile-stack-toggle state=on Mood');
    expect(await run(page, '/profile-stack-choose'), 'the fallback until something is chosen').toBe('Wild');
    expect((await getValues(page))[0]).toBe(1.25);
    expect(await run(page, '/profile-stack-choose Calm')).toBe('Calm');
    expect((await getValues(page))[0]).toBe(0.25);
    expect((await runJson(page, '/profile-stack return=object'))[1].choice).toMatchObject({ id: 'calm', chosenBy: 'user', options: [{ id: 'calm', name: 'Calm' }, { id: 'wild', name: 'Wild' }] });
    expect(await run(page, '/profile-stack-choose adaptive=Mood <None>')).toBe('<None>');
    expect(await run(page, '/profile-stack-choose auto=true')).toBe('Wild');
    expect((await runJson(page, '/profile-stack return=object'))[1].choice.chosenBy).toBe('fallback');
});

test('partial profiles and shared connections are saved', async ({ page }) => {
    expect(await run(page, '/profile-partial values={"temperature":0.35} description="For letters" Letters | /profile-stack-add')).toBe('["Letters"]');
    expect((await getValues(page))[0]).toBe(0.35);
    expect(await getProfile(page, 'Letters')).toMatchObject({ description: 'For letters', values: { temperature: 0.35 } });
    expect(await run(page, '/profile-partial settings=["top-p"] Letters')).toBe('Letters');
    expect(await getProfile(page, 'Letters'), 'the description stays').toMatchObject({ description: 'For letters', values: { 'top-p': 0.65 } });

    expect(await run(page, '/profile-connection profile=Quick')).toBe('<None>');
    expect(await run(page, '/profile-connection profile=Quick Story')).toBe('Story');
    expect((await getProfile(page, 'Quick')).connectionProfileId).toBe('story');
    expect(await run(page, '/profile-connection profile=Quick <None>')).toBe('<None>');
    expect(await getProfile(page, 'Quick')).toMatchObject({ api: 'openai' });
});

test('profiles can be copied, exported and imported', async ({ page }) => {
    expect(await run(page, '/profile-duplicate name="Calm 2" Calm')).toBe('Calm 2');
    expect(await run(page, '/profile-export ["Calm"] | /profile-import')).toMatch(/^\["Calm.+"\]$/);
    expect(await runJson(page, '/decision-info')).toMatchObject({ profile: { name: 'Jev' }, capabilities: { supported: true }, requests: [], worldInfo: null });
});

test('a wrong name or value changes nothing and returns an empty text', async ({ page }) => {
    await run(page, '/profile timeout=0 Story');
    const before = await page.evaluate(() => structuredClone(SillyTavern.getContext().extensionSettings.connectionManager));
    for (const script of [
        '/profile-stack-add', '/profile-stack-add Nobody', '/profile-stack-add Jev', '/profile-stack profile=Mood', '/profile-stack-remove Calm', '/profile-stack-remove Wild',
        '/profile-stack-toggle', '/profile-stack-toggle state=maybe Calm', '/profile-stack-toggle profile=Quick Calm', '/profile-stack-move by=1.5 Calm', '/profile-stack-move Calm',
        '/profile-stack-choose adaptive=Calm Wild', '/profile-stack-choose adaptive=Mood Story', '/profile-partial Story', '/profile-partial values={"nonsense":1} Empty', '/profile-partial values={ Empty',
        '/profile-connection profile=Quick Calm', '/profile-connection profile=Story Story', '/profile-duplicate Nobody', '/profile-export Nobody', '/profile-import nonsense', '/profile-stack-add save=true Story',
    ]) {
        expect(await run(page, script), script).toBe('');
    }
    expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.connectionManager)).toEqual(before);
    await page.evaluate(() => $('#toast-container').remove());
    await run(page, '/profile-stack-add quiet=true Nobody');
    await expect(page.locator('#toast-container .toast')).toHaveCount(0);
});

test('extensions can do the same', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { stack } = SillyTavern.getContext().connectionProfiles;
        const id = await stack.savePartial({ name: 'From an extension', values: { temperature: 0.15 } });
        const added = await stack.add(id);
        const isOn = await stack.setEnabled(id, null);
        const missing = await stack.add('Nobody').catch(error => error.message);
        return { isEnabled: stack.isEnabled(), added, isOn, missing, left: await stack.remove(id), after: stack.get() };
    });
    expect(result).toMatchObject({ isEnabled: true, added: [{ name: 'From an extension', enabled: true, saved: false, settings: ['temperature'] }], isOn: false, missing: 'There is no connection profile with the name "Nobody".', left: [], after: [] });
});

test('the list follows when profiles are copied, renamed and deleted, whatever their kind', async ({ page }) => {
    const getOptions = () => page.evaluate(() => [...document.querySelectorAll('#connection_profiles option')].map(x => x.textContent));
    expect(await run(page, '/profile-duplicate name="Second Quick" Quick')).toBe('Second Quick');
    expect(await getOptions()).toContain('Second Quick');
    await run(page, '/profile timeout=0 Second Quick');
    expect(await run(page, '/profile-delete quiet=true Second Quick'), 'it is in use').toBe('');
    await run(page, '/profile timeout=0 Quick');
    const rename = (from, to) => page.evaluate(async ({ from, to }) => {
        const { savePartialProfile } = await import('./scripts/connection-profiles/composition-store.js');
        const { id, mode, values } = SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.name === from);
        await savePartialProfile({ id, mode, name: to, values, onlyFor: [] });
    }, { from, to });
    await rename('Wild', 'Wilder');
    expect(await getOptions()).toContain('Wilder');
    expect(await getOptions()).not.toContain('Wild');
    await rename('Wilder', 'Wild');
    for (const name of ['Second Quick', 'Wild', 'Mood']) {
        expect(await run(page, `/profile-delete ${name}`)).toBe(name);
        expect(await getProfile(page, name)).toBeUndefined();
        expect(await getOptions()).not.toContain(name);
    }
    expect(await run(page, '/profile-delete quiet=true Wild')).toBe('');
});
