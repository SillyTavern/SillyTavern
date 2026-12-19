import { test, expect } from '@jest/globals';
import { findCycle, getSettingEffect, getStackDecisions, resolveComposition } from '../public/scripts/connection-profiles/composition.js';

/** "A" is the profile that is used. The others are on top of it, or share their connection with it. */

const chat = (id, more = {}) => ({ id, name: `Profile ${id}`, mode: 'cc', exclude: [], ...more });
const text = (id, more = {}) => ({ id, name: `Profile ${id}`, mode: 'tc', exclude: [], ...more });
const heat = (id, temperature, more = {}) => chat(id, { values: { temperature }, ...more });
const adaptive = (id, candidates, more = {}) => ({ id, name: `Profile ${id}`, kind: 'adaptive', candidates, ...more });
const stack = (...ids) => ids.map(id => ({ id: `on-${id}`, profileId: id }));
const custom = (url, model, credential) => ({ version: 1, settings: { custom_url: url, custom_model: model, custom_include_headers: '', custom_include_body: '', custom_exclude_body: '', custom_prompt_post_processing: 'strict' }, credential: { mode: 'reference', key: 'api_key_custom', id: credential } });

/** Resolves the profile "A" */
const resolve = (profiles, more = {}) => {
    const before = structuredClone({ profiles, more });
    const result = resolveComposition({ profiles, profileId: 'A', ...more });
    expect({ profiles, more }).toEqual(before);
    return result;
};
const values = (result) => Object.fromEntries(Object.entries(result.fields).map(([key, field]) => [key, field.value]));
const temperature = (result) => result.fields.temperature?.value;
const all = (entries) => entries.flatMap(entry => [entry, ...all(entry.children)]);
const find = (result, path) => all(result.entries).find(entry => entry.path === path);
const status = (result, path) => find(result, path)?.status;
const codes = (result) => result.issues.map(({ code, path, key }) => [code, path, key]);

test('a stacked profile changes only what it sets, and the highest one wins', () => {
    const result = resolve([
        chat('A', { model: 'own', preset: 'Own', 'stop-strings': '["a"]', stack: stack('B', 'C') }),
        chat('B', { preset: 'From B', values: { temperature: 1 } }), chat('C', { preset: 'From C' }),
    ]);
    expect(values(result)).toEqual({ model: 'own', preset: 'From C', 'stop-strings': '["a"]', temperature: 1 });
    expect(result.fields.preset).toEqual({ value: 'From C', path: 'A/on-C', overridden: [{ value: 'From B', path: 'A/on-B' }, { value: 'Own', path: 'A' }] });
    expect([status(result, 'A'), status(result, 'A/on-B'), status(result, 'A/on-C')]).toEqual(['partial', 'partial', 'active']);
    expect(result.entries[0].children.map(x => [x.kind, x.active, x.total])).toEqual([['stacked', 1, 2], ['stacked', 1, 1]]);
    expect(result.profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], model: 'own', preset: 'From C', 'stop-strings': '["a"]', values: { temperature: 1 } });
});

test('clearing, off and zero are values, and an omitted setting stays omitted', () => {
    const profiles = [chat('A', { 'start-reply-with': 'So', values: { streaming: true, temperature: 1 }, stack: stack('B') }), chat('B', { 'start-reply-with': '', model: '', values: { streaming: false, temperature: 0 } })];
    expect(resolve(profiles).profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], 'start-reply-with': '', values: { streaming: false, temperature: 0 } });
    expect([getSettingEffect({ streaming: false }, 'streaming'), getSettingEffect({ temperature: 0 }, 'temperature'), getSettingEffect({}, 'temperature')]).toEqual(['set', 'set', 'keep']);
});

test('a stacked profile can be saved as off, be turned on and off for now, and reveals what is below it', () => {
    const profiles = [heat('A', 1, { stack: [{ id: 'b', profileId: 'B' }, { id: 'c', profileId: 'C', enabled: false }] }), heat('B', 0.5), heat('C', 0.7)];
    const set = (enabled) => resolve(profiles, { live: { enabled } });
    expect([temperature(set({})), find(set({}), 'A/c').onByDefault, status(set({}), 'A/c')]).toEqual([0.5, false, 'disabled']);
    expect(temperature(set({ 'A/c': true }))).toBe(0.7);
    profiles[0].values.temperature = 2;
    expect(temperature(set({ 'A/b': false }))).toBe(2);
    expect(set({ 'A/b': false }).profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], values: { temperature: 2 } });
});

test('the order is the saved stack, what is on top for now, manual changes, then what is added for one reply', () => {
    const profiles = [heat('A', 1, { stack: stack('B') }), heat('B', 2), heat('C', 3), heat('D', 5)];
    const live = { stack: stack('C'), values: { temperature: 4 } };
    const result = resolve(profiles, { live, attempt: { stack: stack('D') } });
    expect(result.fields.temperature.overridden.map(x => x.value)).toEqual([4, 3, 2, 1]);
    expect([temperature(result), result.fields.temperature.path]).toEqual([5, 'attempt/on-D']);
    expect(temperature(resolve(profiles, { live: { stack: [{ id: 'x', profileId: 'C', enabled: false }] } }))).toBe(2);
    expect(temperature(resolve(profiles, { live: { stack: stack('C'), enabled: { 'live/on-C': false } } }))).toBe(2);
});

test('a stacked profile brings its own stack, and one that is used twice has two places', () => {
    const profiles = [chat('A', { stack: stack('B', 'C') }), chat('B', { stack: stack('D') }), chat('C', { stack: stack('D') }), heat('D', 2, { 'start-reply-with': 'So' })];
    const result = resolve(profiles, { live: { enabled: { 'A/on-C/on-D': false } } });
    expect([status(result, 'A/on-B/on-D'), status(result, 'A/on-C/on-D')]).toEqual(['active', 'disabled']);
    expect(values(result)).toEqual({ 'start-reply-with': 'So', temperature: 2 });
    expect([find(result, 'A/on-B').active, result.isUsable]).toEqual([2, true]);
});

test('a cycle is found before saving, and does no harm if it was saved anyway', () => {
    const profiles = [chat('A', { stack: stack('B') }), adaptive('B', [{ profileId: 'C' }]), chat('C', { model: 'c' }), chat('D', { connectionProfileId: 'A' })];
    expect(findCycle(profiles, 'C', 'A', 'stack')).toEqual(['C', 'A', 'B', 'C']);
    expect(findCycle(profiles, 'A', 'A', 'stack')).toEqual(['A', 'A']);
    expect(findCycle(profiles, 'A', 'C', 'stack')).toBeNull();
    // A shared connection does not bring the stack along
    expect([findCycle(profiles, 'C', 'A', 'connection'), findCycle(profiles, 'A', 'D', 'connection')]).toEqual([null, ['A', 'D', 'A']]);

    const stacked = resolve([chat('A', { stack: stack('B') }), chat('B', { model: 'b', stack: stack('A') })]);
    expect([codes(stacked), stacked.isUsable, values(stacked)]).toEqual([[['profile_cycle', 'A/on-B/on-A', undefined]], false, { model: 'b' }]);
    const shared = resolve([chat('A', { connectionProfileId: 'B' }), chat('B', { api: 'openai', connectionProfileId: 'A' })]);
    expect([codes(shared).map(x => x[0]), shared.isUsable]).toEqual([['profile_cycle'], false]);
});

test('a missing profile, or one that cannot write, blocks automatic use unless it is off', () => {
    const decider = { id: 'D', name: 'D', kind: 'decision', url: 'http://localhost', model: 'm' };
    const result = resolve([chat('A', { model: 'own', stack: stack('gone', 'D') }), decider]);
    expect(codes(result)).toEqual([['profile_missing', 'A/on-gone', undefined], ['profile_kind', 'A/on-D', undefined]]);
    expect([status(result, 'A/on-gone'), status(result, 'A/on-D'), result.isUsable, values(result)]).toEqual(['missing', 'incompatible', false, { model: 'own' }]);

    const off = resolve([chat('A')], { live: { stack: [{ id: 'o', profileId: 'gone', enabled: false }] } });
    expect([off.isUsable, off.issues, status(off, 'live/o')]).toEqual([true, [], 'disabled']);
    expect(resolve([]).isUsable).toBe(false);
});

test('a shared connection brings only the connection, and own settings win over it', () => {
    const server = chat('B', { api: 'openai', model: 'big', 'secret-id': 'key-1', preset: 'From B', values: { temperature: 1 }, stack: stack('C') });
    const result = resolve([chat('A', { model: 'small', preset: 'Own', connectionProfileId: 'B' }), server, heat('C', 2)]);
    expect(values(result)).toEqual({ api: 'openai', model: 'small', 'secret-id': 'key-1', preset: 'Own' });
    expect([result.fields.api.path, find(result, 'A/connection').kind]).toEqual(['A/connection', 'connection']);
    expect(result.profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], api: 'openai', model: 'small', 'secret-id': 'key-1', preset: 'Own' });
    // It can lead to the next one, but it has to lead to a connection
    expect(values(resolve([chat('A', { connectionProfileId: 'D' }), chat('D', { model: 'small', connectionProfileId: 'B' }), server]))).toEqual({ api: 'openai', model: 'small', 'secret-id': 'key-1' });
    const nothing = resolve([chat('A', { connectionProfileId: 'C' }), heat('C', 2)]);
    expect([codes(nothing), nothing.isUsable, values(nothing)]).toEqual([[['connection_missing', 'A/connection', undefined]], false, {}]);
});

test('a Custom connection stays one unit, and only its model and post-processing can be replaced', () => {
    const unit = chat('B', { api: 'custom', 'custom-connection': custom('http://one', 'small', 'key-1'), 'api-url': 'http://one', model: 'small', 'prompt-post-processing': 'strict', 'secret-id': 'key-1' });
    for (const profiles of [[chat('A', { model: 'bigger', connectionProfileId: 'B' }), unit], [{ ...unit, id: 'A', stack: stack('B') }, chat('B', { model: 'bigger' })]]) {
        const { profile, issues } = resolve(profiles);
        expect(issues).toEqual([]);
        expect(profile['custom-connection']).toEqual(custom('http://one', 'bigger', 'key-1'));
        expect(profile).toMatchObject({ api: 'custom', 'api-url': 'http://one', model: 'bigger', 'secret-id': 'key-1' });
    }
    const mixed = resolve([{ ...unit, id: 'A' }], { live: { values: { 'api-url': 'http://two', 'secret-id': 'key-2', 'prompt-post-processing': '' } } });
    expect(codes(mixed)).toEqual([['custom_connection', 'live/manual', 'api-url'], ['custom_connection', 'live/manual', 'secret-id']]);
    expect(mixed.profile['custom-connection'].settings).toMatchObject({ custom_url: 'http://one', custom_prompt_post_processing: '' });
    expect(mixed.profile['secret-id']).toBe('key-1');
});

test('nothing of a connection is left when a higher profile chooses another one', () => {
    const own = { api: 'openrouter', model: 'some/model', 'secret-id': 'key-1', proxy: 'Work', 'openrouter-providers': '["x"]', 'additional-parameters': '{"include_headers":"x"}', preset: 'Mine' };
    const on = (api) => [chat('A', { ...own, stack: stack('B') }), chat('B', { api })];
    expect(values(resolve(on('deepseek')))).toEqual({ api: 'deepseek', preset: 'Mine' });
    // The same API is the same connection
    expect(values(resolve(on('openrouter')))).toEqual(own);
    const unit = chat('A', { api: 'custom', 'custom-connection': custom('http://one', 'small', 'key-1'), 'secret-id': 'key-1', stack: stack('B') });
    expect(values(resolve([unit, chat('B', { api: 'deepseek' })]))).toEqual({ api: 'deepseek' });
    expect(values(resolve([chat('A', { api: 'deepseek', connectionProfileId: 'B' }), chat('B', own)]))).toEqual({ api: 'deepseek' });
});

test('a key is not sent to another server', () => {
    const server = (id, url, more) => text(id, { api: 'koboldcpp', 'api-url': url, ...more });
    const result = resolve([server('A', 'http://one:5001', { 'secret-id': 'key-1', model: 'm', stack: stack('B') }), server('B', 'http://two:5001')]);
    expect(codes(result)).toEqual([['other_server', 'A', 'secret-id']]);
    expect([result.profile['secret-id'], result.profile.model, result.isUsable]).toEqual([undefined, 'm', true]);
    expect(resolve([server('A', 'http://two:5001', { connectionProfileId: 'B' }), server('B', 'http://one:5001', { 'secret-id': 'key-1' })]).profile['secret-id']).toBeUndefined();
    expect(resolve([server('A', 'http://one:5001', { connectionProfileId: 'B' }), server('B', 'http://one:5001', { 'secret-id': 'key-1' })]).profile['secret-id']).toBe('key-1');
    // A region is no server
    expect(resolve([chat('A', { api: 'vertexai', 'api-url': 'global', 'secret-id': 'key-1', stack: stack('B') }), chat('B', { 'api-url': 'us-east1' })]).profile).toMatchObject({ 'api-url': 'us-east1', 'secret-id': 'key-1' });
});

test('settings of the other type of API do not fit', () => {
    const result = resolve([chat('A', { api: 'openai', model: 'gpt', stack: stack('B') }), text('B', { preset: 'Text preset', instruct: 'ChatML', 'stop-strings': '["x"]' })]);
    expect(codes(result)).toEqual([['preset_mode', 'A/on-B', 'preset'], ['mode', 'A/on-B', 'instruct']]);
    expect([values(result), result.profile.mode, result.isUsable, status(result, 'A/on-B')]).toEqual([{ api: 'openai', model: 'gpt', 'stop-strings': '["x"]' }, 'cc', true, 'partial']);

    const local = resolve([text('A', { api: 'novel', preset: 'Novel preset' })], { live: { values: { preset: 'Other', proxy: 'Work' } } });
    expect([local.profile.preset, codes(local)]).toEqual(['Other', [['mode', 'live/manual', 'proxy']]]);
    expect(codes(resolve([text('A', { api: 'novel', stack: stack('B') }), text('B', { api: 'kobold' })], { live: { values: { preset: 'Kobold preset' } } }))).toEqual([]);
    expect(codes(resolve([text('A', { api: 'novel', preset: 'Novel preset', stack: stack('B') }), text('B', { api: 'kobold' })]))).toEqual([['preset_mode', 'A', 'preset']]);
});

test('a stacked profile can choose an API of the other type', () => {
    const { profile } = resolve([chat('A', { api: 'openai', model: 'gpt', preset: 'Chat', stack: stack('B') }), text('B', { api: 'koboldcpp', 'api-url': 'http://localhost:5001' })]);
    expect(profile).toEqual({ id: 'A', name: 'Profile A', exclude: [], mode: 'tc', api: 'koboldcpp', 'api-url': 'http://localhost:5001' });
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

test('an excluded setting is used when it comes from a stacked profile, and a kept connection stays kept', () => {
    expect(resolve([chat('A', { exclude: ['preset', 'model'], stack: stack('B') }), chat('B', { preset: 'From B' })]).profile).toMatchObject({ preset: 'From B', exclude: ['model'] });
    const kept = { api: 'custom', 'custom-connection': { version: 1, excluded: true } };
    expect(resolve([chat('A', { ...kept, stack: stack('B') }), chat('B', { preset: 'From B' })]).profile['custom-connection']).toEqual({ version: 1, excluded: true });
    const replaced = resolve([chat('A', { ...kept, stack: stack('B') }), chat('B', { api: 'openai', preset: 'From B' })]).profile;
    expect([replaced.api, replaced.preset, Object.hasOwn(replaced, 'custom-connection')]).toEqual(['openai', 'From B', false]);
});

test('a setting of a newer version is reported and not used', () => {
    const result = resolve([chat('A', { stack: stack('B') }), chat('B', { values: { 'new-thing': 1, constructor: 2, temperature: 1 } })]);
    expect(codes(result)).toEqual([['unknown_setting', 'A/on-B', 'new-thing'], ['unknown_setting', 'A/on-B', 'constructor']]);
    expect([values(result), status(result, 'A/on-B')]).toEqual([{ temperature: 1 }, 'partial']);
});

test('what is on top for now resolves without a profile', () => {
    const result = resolveComposition({ profiles: [chat('B', { model: 'b' })], live: { stack: stack('B'), values: { temperature: 1 } } });
    expect([values(result), result.profile]).toEqual([{ model: 'b', temperature: 1 }, { mode: 'cc', model: 'b', values: { temperature: 1 } }]);
});

const calm = heat('calm', 0.5);
const wild = heat('wild', 1.5, { description: 'Fights' });
const moods = [{ profileId: 'calm', description: 'Quiet scenes' }, { profileId: 'wild' }];

test('an adaptive profile in a stack stands for one candidate: of this reply, then of the user, then the fallback', () => {
    const profiles = [heat('A', 1, { stack: stack('mood') }), adaptive('mood', moods, { fallbackProfileId: 'calm' }), calm, wild];
    const choose = (id) => ({ choices: { 'A/on-mood': id } });
    expect(temperature(resolve(profiles))).toBe(0.5);
    expect(temperature(resolve(profiles, { live: choose('wild') }))).toBe(1.5);
    expect(temperature(resolve(profiles, { live: choose('wild'), attempt: choose('calm') }))).toBe(0.5);
    expect(temperature(resolve(profiles, { live: choose('none') }))).toBe(1);
    expect(temperature(resolve(profiles, { live: { ...choose('wild'), enabled: { 'A/on-mood': false } } }))).toBe(1);
    // An answer that is not an option does not count
    expect(temperature(resolve(profiles, { live: choose('wild'), attempt: choose('/api koboldcpp') }))).toBe(1.5);

    const result = resolve(profiles, { live: choose('wild') });
    expect(find(result, 'A/on-mood').choice).toMatchObject({ chosenId: 'wild', chosenBy: 'live', isOpen: false, options: [{ profileId: 'calm', description: 'Quiet scenes', isUsable: true }, { profileId: 'wild', description: 'Fights', isUsable: true }] });
    expect([status(result, 'A/on-mood'), status(result, 'A/on-mood/wild'), status(result, 'A/on-mood/calm')]).toEqual(['active', 'active', 'disabled']);
    expect(result.profile).toEqual({ id: 'A', name: 'Profile A', mode: 'cc', exclude: [], values: { temperature: 1.5 } });
});

test('a candidate that is not chosen does not block anything, and a chosen one that is gone does', () => {
    const profiles = [chat('A', { stack: stack('who') }), adaptive('who', [{ profileId: 'B' }, { profileId: 'gone' }], { fallbackProfileId: 'B' }), chat('B', { model: 'b' })];
    expect([values(resolve(profiles)), resolve(profiles).isUsable]).toEqual([{ model: 'b' }, true]);
    expect(resolve(profiles, { live: { choices: { 'A/on-who': 'gone' } } }).isUsable).toBe(false);
});

test('a decision is only needed where it can matter and the user left it open', () => {
    const profiles = [
        chat('A', { stack: stack('mood', 'who') }),
        adaptive('mood', moods, { routingInstruction: 'Pick the mood', decisionProfileId: 'jev' }),
        adaptive('who', [{ profileId: 'B' }, { profileId: 'C', description: 'Short replies' }], { fallbackProfileId: 'C' }),
        chat('B', { description: 'Long scenes', stack: stack('mood') }), chat('C', { stack: [{ id: 'off', profileId: 'mood', enabled: false }] }), calm, wild,
    ];
    const ask = (live) => getStackDecisions({ profiles, profileId: 'A', live });
    const options = [{ id: 'calm', label: 'Profile calm', description: 'Quiet scenes', profileId: 'calm', classId: null }, expect.objectContaining({ id: 'wild', description: 'Fights' }), expect.objectContaining({ profileId: 'none' })];
    expect(ask()).toEqual([
        { path: 'A/on-mood', name: 'Profile mood', instruction: 'Pick the mood', decisionProfileId: 'jev', options },
        { path: 'A/on-who', name: 'Profile who', instruction: expect.any(String), decisionProfileId: '', options: [expect.objectContaining({ profileId: 'B', description: 'Long scenes' }), expect.objectContaining({ profileId: 'C' })] },
        { path: 'A/on-who/B/on-mood', name: 'Profile mood', instruction: 'Pick the mood', decisionProfileId: 'jev', options },
    ]);
    // The user chose the other profile, so what is on top of this one cannot matter
    expect(ask({ choices: { 'A/on-who': 'C' } }).map(x => x.path)).toEqual(['A/on-mood']);
    expect(ask({ choices: { 'A/on-who': 'C' }, enabled: { 'A/on-mood': false } })).toEqual([]);
    expect(ask({ choices: { 'A/on-who': 'B', 'A/on-mood': 'none', 'A/on-who/B/on-mood': 'calm' } })).toEqual([]);
});

test('a decision model is only offered candidates that exist, fit and are described', () => {
    const offer = (more) => getStackDecisions({ profiles: [chat('A', { stack: stack('mood') }), adaptive('mood', [{ profileId: 'calm' }, { profileId: 'wild' }, { profileId: 'gone', description: 'Deleted' }, { profileId: 'A', description: 'Itself' }], more), calm, wild], profileId: 'A' })[0]?.options.map(x => [x.id, x.profileId]);
    expect(offer()).toEqual([['wild', 'wild'], ['none', 'none']]);
    expect(offer({ fallbackProfileId: 'calm' })).toBeUndefined();
    // With classes, their descriptions count, and the first candidate that fits is used
    const classes = [{ id: 'c1', name: 'Slow', description: 'Talk', profileIds: ['gone', 'calm'] }, { id: 'c2', name: 'Fast', description: 'Action', profileIds: ['wild'] }];
    expect(offer({ classes, fallbackProfileId: 'calm' })).toEqual([['c1', 'calm'], ['c2', 'wild']]);
});
