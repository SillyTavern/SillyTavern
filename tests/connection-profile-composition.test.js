import { test, expect } from '@jest/globals';
import { findIncludeCycle, getDecisionGroups, getSettingEffect, resolveComposition, validateGroup } from '../public/scripts/connection-profiles/composition.js';

/** The cases agreed in the design: A to D are profiles, S is a switch. */

const chat = (id, more = {}) => ({ id, name: `Profile ${id}`, mode: 'cc', exclude: [], ...more });
const text = (id, more = {}) => ({ id, name: `Profile ${id}`, mode: 'tc', exclude: [], ...more });
const include = (...ids) => ids.map(id => ({ id: `to-${id}`, profileId: id }));
const custom = (url, model, credential) => ({ version: 1, settings: { custom_url: url, custom_model: model, custom_include_headers: '', custom_include_body: '', custom_exclude_body: '', custom_prompt_post_processing: 'strict' }, credential: { mode: 'reference', key: 'api_key_custom', id: credential } });

/** Resolves the profile "A" */
const resolve = (profiles, more = {}) => {
    const before = structuredClone({ profiles, more });
    const result = resolveComposition({ profiles, profileId: 'A', ...more });
    expect({ profiles, more }).toEqual(before);
    return result;
};
const values = (result) => Object.fromEntries(Object.entries(result.fields).map(([key, field]) => [key, field.value]));
const all = (entries) => entries.flatMap(entry => [entry, ...all(entry.children)]);
const status = (result, path) => all(result.entries).find(entry => entry.path === path)?.status;
const codes = (result) => result.issues.map(({ code, path, key }) => [code, path, key]);

test('a profile wins over what it includes, and of two included profiles the later one wins', () => {
    const result = resolve([
        chat('A', { model: 'own', includes: include('B', 'C') }),
        chat('B', { model: 'b', preset: 'From B', 'stop-strings': '["b"]' }), chat('C', { preset: 'From C' }),
    ]);
    expect(values(result)).toEqual({ model: 'own', preset: 'From C', 'stop-strings': '["b"]' });
    expect(result.fields.model).toEqual({ value: 'own', path: 'A', overridden: [{ value: 'b', path: 'A/to-B' }] });
    expect([status(result, 'A'), status(result, 'A/to-B'), status(result, 'A/to-C')]).toEqual(['active', 'partial', 'active']);
    expect(result.entries[0].children.map(x => [x.active, x.total])).toEqual([[1, 3], [1, 1]]);
    expect(result.profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], model: 'own', preset: 'From C', 'stop-strings': '["b"]' });
});

test('clearing, off and zero are values, and an omitted setting stays omitted', () => {
    const profiles = [
        chat('A', { 'start-reply-with': '', includes: include('B'), switches: [{ id: 's', name: 'S', values: { streaming: false, temperature: 0, model: '' } }] }),
        chat('B', { 'start-reply-with': 'So', values: { streaming: true, temperature: 1 } }),
    ];
    const off = resolve(profiles);
    expect(values(off)).toEqual({ 'start-reply-with': '', streaming: true, temperature: 1 });
    expect(off.fields['start-reply-with'].path).toBe('A');
    expect(status(off, 'A/s')).toBe('disabled');

    const on = resolve(profiles, { live: { enabled: { 'A/s': true } } });
    expect(on.profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], 'start-reply-with': '', values: { streaming: false, temperature: 0 } });
    expect([status(on, 'A/s'), on.fields.temperature.path]).toEqual(['active', 'A/s']);
});

test('a switch that is turned off reveals what is below it now', () => {
    const profiles = [chat('A', { includes: include('B'), switches: [{ id: 's', name: 'S', values: { temperature: 0.5 }, onByDefault: true }] }), chat('B', { values: { temperature: 1 } })];
    expect(values(resolve(profiles))).toEqual({ temperature: 0.5 });
    profiles[1].values.temperature = 2;
    expect(values(resolve(profiles, { live: { enabled: { 'A/s': false } } }))).toEqual({ temperature: 2 });
});

test('the order is switches, overlays, manual changes, then what is added for one reply', () => {
    const profiles = [chat('A', { values: { temperature: 1 }, switches: [{ id: 's', name: 'S', values: { temperature: 2 }, onByDefault: true }, { id: 't', name: 'T', values: { temperature: 3 } }] }), chat('B', { values: { temperature: 4 } }), chat('C', { values: { temperature: 6 } })];
    const live = { overlays: [{ id: 'o', profileId: 'B' }], values: { temperature: 5 } };
    const result = resolve(profiles, { live, attempt: { overlays: [{ id: 'p', profileId: 'C' }] } });
    expect(result.fields.temperature.overridden.map(x => x.value)).toEqual([5, 4, 2, 1]);
    expect([result.fields.temperature.value, result.fields.temperature.path]).toEqual([6, 'attempt:overlay:p']);
    expect(values(resolve(profiles, { live: { ...live, enabled: { 'A/t': true } } })).temperature).toBe(5);
    expect(values(resolve(profiles, { live: { overlays: [{ id: 'o', profileId: 'B', enabled: false }] } })).temperature).toBe(2);
});

test('a profile that is reached twice has two entries, and its own switches for each', () => {
    const profiles = [chat('A', { includes: include('B', 'C') }), chat('B', { includes: include('D') }), chat('C', { includes: include('D') }), chat('D', { 'start-reply-with': 'So', switches: [{ id: 's', name: 'S', values: { temperature: 2 } }] })];
    const result = resolve(profiles, { live: { enabled: { 'A/to-B/to-D/s': true } } });
    expect([status(result, 'A/to-B/to-D'), status(result, 'A/to-C/to-D')]).toEqual(['partial', 'active']);
    expect([status(result, 'A/to-B/to-D/s'), status(result, 'A/to-C/to-D/s')]).toEqual(['active', 'disabled']);
    expect(values(result)).toEqual({ 'start-reply-with': 'So', temperature: 2 });
    expect(result.isUsable).toBe(true);
});

test('a cycle is found before saving, and does no harm if it was saved anyway', () => {
    const profiles = [chat('A', { includes: include('B') }), chat('B', { includes: include('C') }), chat('C', { model: 'c' })];
    expect(findIncludeCycle(profiles, 'C', 'A')).toEqual(['C', 'A', 'B', 'C']);
    expect(findIncludeCycle(profiles, 'A', 'A')).toEqual(['A', 'A']);
    expect(findIncludeCycle(profiles, 'A', 'C')).toBeNull();

    profiles[2].includes = include('A');
    const result = resolve(profiles);
    expect(codes(result)).toEqual([['profile_cycle', 'A/to-B/to-C/to-A', undefined]]);
    expect([result.isUsable, values(result)]).toEqual([false, { model: 'c' }]);
});

test('a missing profile, or one that cannot write, blocks automatic use unless it is off', () => {
    const profiles = [chat('A', { model: 'own', includes: include('gone', 'D') }), { id: 'D', name: 'D', kind: 'decision', url: 'http://localhost', model: 'm' }];
    const result = resolve(profiles);
    expect(codes(result)).toEqual([['profile_missing', 'A/to-gone', undefined], ['profile_kind', 'A/to-D', undefined]]);
    expect([status(result, 'A/to-gone'), status(result, 'A/to-D'), result.isUsable, values(result)]).toEqual(['missing', 'incompatible', false, { model: 'own' }]);

    const off = resolve([chat('A')], { live: { overlays: [{ id: 'o', profileId: 'gone', enabled: false }] } });
    expect([off.isUsable, off.issues, status(off, 'overlay:o')]).toEqual([true, [], 'disabled']);
    expect(resolve([]).isUsable).toBe(false);
});

test('a Custom connection stays one unit, and only its model and post-processing can be replaced', () => {
    const profiles = [
        chat('A', { model: 'bigger', includes: include('B') }),
        chat('B', { api: 'custom', 'custom-connection': custom('http://one', 'small', 'key-1'), 'api-url': 'http://one', model: 'small', 'prompt-post-processing': 'strict', 'secret-id': 'key-1' }),
    ];
    const { profile, issues } = resolve(profiles);
    expect(issues).toEqual([]);
    expect(profile['custom-connection']).toEqual(custom('http://one', 'bigger', 'key-1'));
    expect(profile).toMatchObject({ api: 'custom', 'api-url': 'http://one', model: 'bigger', 'secret-id': 'key-1' });

    const mixed = resolve(profiles, { live: { values: { 'api-url': 'http://two', 'secret-id': 'key-2', 'prompt-post-processing': '' } } });
    expect(codes(mixed)).toEqual([['custom_connection', 'manual', 'api-url'], ['custom_connection', 'manual', 'secret-id']]);
    expect(mixed.profile['custom-connection'].settings).toMatchObject({ custom_url: 'http://one', custom_prompt_post_processing: '' });
    expect(mixed.profile['secret-id']).toBe('key-1');
});

test('nothing of a connection is left when a higher entry chooses another one', () => {
    const below = { api: 'openrouter', model: 'some/model', 'secret-id': 'key-1', proxy: 'Work', 'openrouter-providers': '["x"]', 'additional-parameters': '{"include_headers":"x"}', preset: 'Mine' };
    const changed = resolve([chat('A', { api: 'deepseek', includes: include('B') }), chat('B', below)]);
    expect(values(changed)).toEqual({ api: 'deepseek', preset: 'Mine' });
    expect(changed.profile.exclude).toEqual([]);
    expect(values(resolve([chat('A', { api: 'deepseek', includes: include('B') }), chat('B', { api: 'custom', 'custom-connection': custom('http://one', 'small', 'key-1'), 'secret-id': 'key-1' })]))).toEqual({ api: 'deepseek' });
    // The same API is the same connection
    expect(values(resolve([chat('A', { api: 'openrouter', includes: include('B') }), chat('B', below)]))).toEqual(below);
});

test('a key is not sent to another server', () => {
    const server = (id, url, more) => text(id, { api: 'koboldcpp', 'api-url': url, ...more });
    const result = resolve([server('A', 'http://two:5001', { includes: include('B') }), server('B', 'http://one:5001', { 'secret-id': 'key-1', model: 'm' })]);
    expect(codes(result)).toEqual([['other_server', 'A/to-B', 'secret-id']]);
    expect([result.profile['secret-id'], result.profile.model, result.isUsable]).toEqual([undefined, 'm', true]);
    expect(resolve([server('A', 'http://one:5001', { includes: include('B') }), server('B', 'http://one:5001', { 'secret-id': 'key-1' })]).profile['secret-id']).toBe('key-1');
    // A region is no server
    const region = resolve([chat('A', { 'api-url': 'us-east1', includes: include('B') }), chat('B', { api: 'vertexai', 'api-url': 'global', 'secret-id': 'key-1' })]);
    expect(region.profile).toMatchObject({ 'api-url': 'us-east1', 'secret-id': 'key-1' });
});

test('settings of the other type of API do not fit', () => {
    const result = resolve([chat('A', { api: 'openai', model: 'gpt', includes: include('B') }), text('B', { api: 'koboldcpp', preset: 'Text preset', instruct: 'ChatML', 'stop-strings': '["x"]' })]);
    expect(codes(result)).toEqual([['preset_mode', 'A/to-B', 'preset'], ['mode', 'A/to-B', 'instruct']]);
    expect([values(result), result.profile.mode, result.isUsable]).toEqual([{ api: 'openai', model: 'gpt', 'stop-strings': '["x"]' }, 'cc', true]);
    expect(status(result, 'A/to-B')).toBe('partial');

    // An overlay that says nothing about the API takes the mode from below, whatever it was saved in
    const local = resolve([text('A', { api: 'novel', preset: 'Novel preset' })], { live: { overlays: [{ id: 'o', profileId: 'A' }], values: { preset: 'Other', 'proxy': 'Work' } } });
    expect([local.profile.preset, codes(local)]).toEqual(['Other', [['mode', 'manual', 'proxy']]]);
    expect(codes(resolve([text('A', { api: 'novel', includes: include('B') }), text('B', { api: 'kobold', preset: 'Kobold preset' })]))).toEqual([['preset_mode', 'A/to-B', 'preset']]);
});

test('a switch can choose an API of the other type', () => {
    const profiles = [chat('A', { api: 'openai', model: 'gpt', preset: 'Chat', switches: [{ id: 's', name: 'Local', mode: 'tc', values: { api: 'koboldcpp', 'api-url': 'http://localhost:5001' }, onByDefault: true }] })];
    expect(resolve(profiles).profile).toMatchObject({ mode: 'tc', api: 'koboldcpp', 'api-url': 'http://localhost:5001' });
    expect(resolve(profiles).profile).not.toHaveProperty('model');
    expect(resolve(profiles).profile).not.toHaveProperty('preset');
});

test('a profile without the new fields resolves to itself', () => {
    const peculiar = [
        chat('A', { api: 'openai', model: '', 'prompt-post-processing': 'none', 'stop-strings': '[]', instruct: 'left over', somethingNew: { a: [1] }, exclude: ['preset', 'model'] }),
        text('A', { api: 'ooba', 'sysprompt-state': 'false', tokenizer: 'best_match', 'secret-id': 'key' }),
        chat('A', { api: 'custom', 'custom-connection': { version: 1, excluded: true }, exclude: ['custom-connection'] }),
        chat('A', { api: 'custom', 'custom-connection': custom('http://one', 'small', 'key-1'), model: 'small' }),
        { id: 'A', name: 'Nothing' },
    ];
    for (const profile of peculiar) {
        const result = resolve([profile]);
        expect(result.profile).toEqual(profile);
        expect([result.issues, result.isUsable, result.entries.length]).toEqual([[], true, 1]);
    }
});

test('an excluded setting is used when it comes from an included profile, and a kept connection stays kept', () => {
    expect(resolve([chat('A', { exclude: ['preset', 'model'], includes: include('B') }), chat('B', { preset: 'From B' })]).profile).toMatchObject({ preset: 'From B', exclude: ['model'] });
    const kept = chat('B', { api: 'custom', 'custom-connection': { version: 1, excluded: true }, preset: 'From B' });
    expect(resolve([chat('A', { includes: include('B') }), kept]).profile['custom-connection']).toEqual({ version: 1, excluded: true });
    const replaced = resolve([chat('A', { api: 'openai', includes: include('B') }), kept]).profile;
    expect([replaced.api, replaced.preset, Object.hasOwn(replaced, 'custom-connection')]).toEqual(['openai', 'From B', false]);
});

test('a setting of a newer version is reported and not used', () => {
    const result = resolve([chat('A', { switches: [{ id: 's', name: 'S', values: { 'new-thing': 1, constructor: 2, temperature: 1 }, onByDefault: true }] })]);
    expect(codes(result)).toEqual([['unknown_setting', 'A/s', 'new-thing'], ['unknown_setting', 'A/s', 'constructor']]);
    expect([values(result), status(result, 'A/s')]).toEqual([{ temperature: 1 }, 'partial']);
});

test('temporary layers resolve without a profile', () => {
    const result = resolveComposition({ profiles: [chat('B', { model: 'b' })], live: { overlays: [{ id: 'o', profileId: 'B' }], values: { temperature: 1 } } });
    expect([values(result), result.profile]).toEqual([{ model: 'b', temperature: 1 }, { mode: 'cc', model: 'b', values: { temperature: 1 } }]);
});

test('generation settings count as set when they are off or zero', () => {
    expect([getSettingEffect({ streaming: false }, 'streaming'), getSettingEffect({ temperature: 0 }, 'temperature'), getSettingEffect({}, 'temperature')]).toEqual(['set', 'set', 'keep']);
});

const setOf = (id, temperature) => ({ id, name: `Set ${id}`, values: { temperature } });
const moods = (more = {}) => ({ id: 'mood', name: 'Mood', options: [{ entryId: 'calm', description: 'Quiet scenes' }, { entryId: 'wild', description: 'Fights' }], defaultId: 'calm', ...more });
const temperature = (result) => result.fields.temperature?.value;

test('only one option of a group is on: the one of this reply, then that of the user, then the default', () => {
    const profiles = [chat('A', { switches: [{ ...setOf('calm', 0.5), onByDefault: true }, { ...setOf('wild', 1.5), onByDefault: true }], groups: [moods()] })];
    const choose = (id) => ({ choices: { 'A/mood': id } });
    expect(temperature(resolve(profiles))).toBe(0.5);
    expect(temperature(resolve(profiles, { live: choose('wild') }))).toBe(1.5);
    expect(temperature(resolve(profiles, { live: choose('wild'), attempt: choose('calm') }))).toBe(0.5);
    expect(temperature(resolve(profiles, { live: choose('none') }))).toBeUndefined();
    // A switch in a group is not turned on by itself, and an answer that is not an option does not count
    expect(temperature(resolve(profiles, { live: { enabled: { 'A/wild': true } } }))).toBe(0.5);
    expect(temperature(resolve(profiles, { live: choose('wild'), attempt: choose('/api koboldcpp') }))).toBe(1.5);
    expect(resolve(profiles, { live: choose('wild') }).groups[0]).toMatchObject({ path: 'A/mood', chosenId: 'wild', chosenBy: 'live' });
    expect(resolve(profiles).profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], values: { temperature: 0.5 } });
});

test('whole profiles can be options too, and one that is not chosen does not block anything', () => {
    const profiles = [chat('A', { includes: include('B', 'X'), groups: [{ id: 'g', name: 'G', options: [{ entryId: 'to-B' }, { entryId: 'to-X' }], defaultId: 'to-B' }] }), chat('B', { model: 'b' })];
    const result = resolve(profiles);
    expect([values(result), result.isUsable, status(result, 'A/to-X')]).toEqual([{ model: 'b' }, true, 'disabled']);
    expect(resolve(profiles, { live: { choices: { 'A/g': 'to-X' } } }).isUsable).toBe(false);
});

test('a decision is only needed for groups that can matter and that the user left open', () => {
    const profiles = [
        chat('A', {
            includes: include('B', 'C'), switches: [setOf('calm', 0.5), setOf('wild', 1.5)],
            groups: [moods({ byDecision: true, isOptional: true, instruction: 'Pick the mood' }), { id: 'who', name: 'Who', byDecision: true, options: [{ entryId: 'to-B' }, { entryId: 'to-C', description: 'Short replies' }], defaultId: 'to-C' }],
        }),
        chat('B', { description: 'Long scenes', switches: [setOf('calm', 0.6), setOf('wild', 1.6)], groups: [moods({ byDecision: true })] }),
        chat('C', { switches: [setOf('calm', 0.7), setOf('wild', 1.7)], groups: [moods()] }),
    ];
    const ask = (live) => getDecisionGroups({ profiles, profileId: 'A', live });
    expect(ask()).toEqual([
        { path: 'A/mood', name: 'Mood', instruction: 'Pick the mood', options: [{ id: 'calm', label: 'Set calm', description: 'Quiet scenes' }, { id: 'wild', label: 'Set wild', description: 'Fights' }, { id: 'none', label: 'None of these', description: expect.any(String) }] },
        { path: 'A/who', name: 'Who', instruction: expect.any(String), options: [{ id: 'to-B', label: 'Profile B', description: 'Long scenes' }, { id: 'to-C', label: 'Profile C', description: 'Short replies' }] },
        { path: 'A/to-B/mood', name: 'Mood', instruction: expect.any(String), options: [expect.objectContaining({ id: 'calm' }), expect.objectContaining({ id: 'wild' })] },
    ]);
    // The user chose the other profile, so the group of this one cannot matter
    expect(ask({ choices: { 'A/who': 'to-C' } }).map(x => x.path)).toEqual(['A/mood']);
    expect(ask({ choices: { 'A/who': 'to-B', 'A/mood': 'none', 'A/to-B/mood': 'calm' } })).toEqual([]);
});

test('a decision model is only offered options that exist and are described', () => {
    const profiles = (more) => [chat('A', { includes: include('X'), switches: [setOf('calm', 0.5), setOf('wild', 1.5)], groups: [moods({ byDecision: true, ...more })] })];
    const options = [{ entryId: 'calm', description: 'Quiet scenes' }, { entryId: 'wild' }, { entryId: 'to-X', description: 'Deleted' }, { entryId: 'gone', description: 'Deleted' }];
    expect(getDecisionGroups({ profiles: profiles({ options }), profileId: 'A' })).toEqual([]);
    expect(getDecisionGroups({ profiles: profiles({ options, isOptional: true }), profileId: 'A' })[0].options.map(x => x.id)).toEqual(['calm', 'none']);
});

test('a group is checked before it is saved', () => {
    const profile = chat('A', { includes: include('B'), switches: [setOf('calm', 0.5), setOf('wild', 1.5), setOf('other', 1)], groups: [moods(), { id: 'g', name: 'G', options: [{ entryId: 'other' }, { entryId: 'to-B' }] }] });
    const check = (more) => validateGroup(moods(more), profile, [profile, chat('B')]).map(x => x.code);
    expect(check()).toEqual([]);
    expect(check({ name: ' ', options: [] })).toEqual(['name_missing', 'options_missing', 'default_missing']);
    expect(check({ options: [{ entryId: 'calm' }, { entryId: 'other' }], byDecision: true })).toEqual(['option_twice', 'description_missing']);
    expect(check({ options: [{ entryId: 'calm' }, { entryId: 'gone' }] })).toEqual(['option_missing']);
});
