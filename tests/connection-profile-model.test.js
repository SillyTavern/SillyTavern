import { describe, expect, test } from '@jest/globals';
import { exportProfiles, findProfileExact, getProfileKind, getProfileMetadata, importProfiles, isCompletionProfile, normalizeProfile, resolveProfileDescription, validateProfile } from '../public/scripts/connection-profiles/model.js';

/** As saved by a version that knows neither kinds nor descriptions */
const old = { id: 'old', mode: 'cc', name: 'Old', api: 'openai', model: 'gpt', 'secret-id': 'secret-1', exclude: [] };
const fast = { id: 'fast', mode: 'tc', name: 'Fast', api: 'llamacpp', description: 'Short talk' };
const jev = { id: 'jev', name: 'Jev', kind: 'decision', protocol: 'systemone', url: 'https://decisions.test/v1/systemone', model: 'jev-1.14.0' };
const route = (extra = {}) => normalizeProfile({ id: 'route', name: 'Route', kind: 'adaptive', decisionProfileId: 'jev', candidates: [{ profileId: 'old', description: 'Big scenes' }, 'fast'], fallbackProfileId: 'fast', ...extra });
const codes = (profile, profiles = [old, fast, jev, profile]) => validateProfile(profile, profiles).map(x => x.code);

describe('kinds', () => {
    test('an old profile is a completion profile and is not changed', () => {
        expect(getProfileKind(old)).toBe('completion');
        expect(normalizeProfile(old)).toEqual(old);
        expect(codes(old)).toEqual([]);
    });

    test('a kind of a newer version is never treated as a connection', () => {
        const future = { id: 'x', name: 'X', kind: 'vision' };
        expect(isCompletionProfile(future)).toBe(false);
        expect(codes(future)).toEqual(['kind_unknown']);
    });
});

describe('descriptions', () => {
    test('a call wins over the route, and the route over the profile', () => {
        expect(resolveProfileDescription(fast, { call: 'A', route: 'B' })).toEqual({ text: 'A', source: 'call' });
        expect(resolveProfileDescription(fast, { call: ' ', route: 'B' })).toEqual({ text: 'B', source: 'route' });
        expect(resolveProfileDescription(fast)).toEqual({ text: 'Short talk', source: 'profile' });
        expect(resolveProfileDescription(old)).toEqual({ text: '', source: 'none' });
    });
});

describe('validation', () => {
    test('decision profiles need a plain address and a model', () => {
        expect(codes(jev)).toEqual([]);
        expect(codes({ ...jev, url: 'https://user:key@decisions.test/', model: '' })).toEqual(['url_invalid', 'model_missing']);
        expect(codes({ ...jev, url: 'file:///etc/passwd', protocol: 'mcp' })).toEqual(['protocol_unknown', 'url_invalid']);
    });

    test('a route may only write with completion profiles', () => {
        expect(codes(route())).toEqual([]);
        expect(codes(route({ candidates: ['jev'], fallbackProfileId: '' }))).toEqual(['profile_kind', 'description_missing']);
        expect(codes(route({ fallbackProfileId: 'route' }))).toEqual(['profile_kind']);
        expect(codes(route({ decisionProfileId: 'route' }))).toEqual(['profile_kind']);
        expect(codes(route({ candidates: [] }))).toEqual(['candidates_missing']);
        expect(codes(route({ candidates: ['gone', 'fast', 'fast'] }))).toEqual(['candidate_twice', 'profile_missing']);
    });

    test('a connection without any description cannot be chosen', () => {
        expect(codes(route({ candidates: ['old', 'fast'] }))).toEqual(['description_missing']);
    });

    test('classes describe themselves and use listed connections', () => {
        const classes = [{ id: 'quality', description: 'Turning points', profileIds: ['old'] }, { id: 'fast', name: 'Fast', description: 'Small talk', profileIds: ['fast', 'old'] }];
        expect(codes(route({ candidates: ['old', 'fast'], classes }))).toEqual([]);
        expect(codes(route({ candidates: ['fast'], classes: [{ id: 'a', profileIds: ['old'] }, { id: 'a', description: 'x', profileIds: [] }] })))
            .toEqual(['class_twice', 'class_description', 'class_member', 'class_empty']);
    });
});

test('finds exact names only, and refuses one that is not unique', () => {
    expect(findProfileExact([old, fast], 'Fast')).toBe(fast);
    expect(findProfileExact([old, fast], 'fast')).toBe(fast);
    expect(findProfileExact([old, fast], 'Fas')).toBeNull();
    expect(findProfileExact([fast, { ...fast, id: 'two' }], 'Fast')).toBeNull();
    expect(findProfileExact([fast], '')).toBeNull();
});

describe('decision profiles', () => {
    test('a protocol that belongs to one provider knows its address', () => {
        const luna = normalizeProfile({ id: 'luna', name: 'Luna', kind: 'decision', protocol: 'openai', model: 'gpt-6-luna' });
        expect(luna.url).toBe('https://api.openai.com/v1/decisions');
        expect(validateProfile(luna, [luna])).toEqual([]);
        expect(normalizeProfile({ ...luna, url: 'http://127.0.0.1:1234/v1/decisions' }).url).toBe('http://127.0.0.1:1234/v1/decisions');
        expect(validateProfile(normalizeProfile({ ...luna, protocol: 'systemone', url: '' }), [luna]).map(x => x.code)).toEqual(['url_invalid']);
    });

    test('the reference to a saved key stays here', () => {
        const profile = normalizeProfile({ ...jev, 'secret-id': ' key-1 ' });
        expect(profile['secret-id']).toBe('key-1');
        expect(JSON.stringify(exportProfiles([profile]))).not.toContain('key-1');
        expect(normalizeProfile({ ...jev, 'secret-id': '' })).not.toHaveProperty('secret-id');
    });
});

describe('export and import', () => {
    const custom = {
        id: 'custom', name: 'Custom', mode: 'cc', api: 'custom', 'secret-id': 'secret-2',
        'additional-parameters': '{"include_body":"a: 1","include_headers":"Authorization: Bearer hidden"}',
        'custom-connection': { version: 1, settings: { custom_url: 'https://x.test/v1', custom_include_headers: 'X-Key: hidden' }, auth: { mode: 'bearer', required: true }, credential: { mode: 'reference', key: 'api_key_custom', id: 'secret-2' } },
    };
    let created = 0;
    const tools = { createId: () => `new-${++created}`, getUniqueName: (name, taken) => taken.includes(name) ? `${name} (1)` : name };

    test('leaves out references to keys, and headers', () => {
        const text = JSON.stringify(exportProfiles([old, custom, jev]));
        expect(text).not.toMatch(/secret-|hidden/);
        expect(text).toContain('a: 1');
        expect(custom['secret-id']).toBe('secret-2');
    });

    test('gives new ids and keeps the references within the file', () => {
        const data = JSON.parse(JSON.stringify(exportProfiles([old, fast, jev, route()])));
        const { profiles, issues } = importProfiles(data, [old, fast, jev], tools);
        expect(profiles.map(x => x.name)).toEqual(['Old (1)', 'Fast (1)', 'Jev (1)', 'Route']);
        const ids = Object.fromEntries(profiles.map(x => [x.name, x.id]));
        expect(profiles[3].candidates.map(x => x.profileId)).toEqual([ids['Old (1)'], ids['Fast (1)']]);
        expect(profiles[3]).toMatchObject({ decisionProfileId: ids['Jev (1)'], fallbackProfileId: ids['Fast (1)'] });
        expect(issues).toEqual([]);
    });

    test('a stack and a shared connection follow the new ids, and nothing is asked before the user turns it on', () => {
        const story = { ...old, id: 'story', name: 'Story', connectionProfileId: 'old', stack: [{ id: 'a', profileId: 'fast' }, { id: 'b', profileId: 'route' }, { id: 'c', profileId: 'gone' }] };
        const calm = { ...fast, onlyFor: ['story'] };
        const { profiles, issues } = importProfiles(exportProfiles([story, { ...old, id: 'old' }, { ...calm, id: 'fast' }, { ...route(), id: 'route' }, jev]), [], tools);
        const ids = Object.fromEntries(profiles.map(x => [x.name, x.id]));
        expect(profiles[0].stack).toEqual([{ id: 'a', profileId: ids.Fast }, { id: 'b', profileId: ids.Route, enabled: false }, { id: 'c', profileId: 'gone' }]);
        expect(profiles[0].connectionProfileId).toBe(ids.Old);
        expect(profiles[2].onlyFor).toEqual([ids.Story]);
        expect(issues.find(x => x.profile === 'Story').issues.map(x => [x.code, x.profileId])).toEqual([['profile_missing', 'gone']]);
    });

    test('reports a missing connection instead of taking one with the same name', () => {
        const { issues } = importProfiles(exportProfiles([route()]), [{ ...old, id: 'other-old' }, { ...fast, id: 'other-fast' }], tools);
        expect(issues[0].issues.map(x => x.code)).toEqual(['profile_missing', 'profile_missing', 'profile_missing', 'profile_missing']);
        expect(() => importProfiles({ profiles: [] }, [], tools)).toThrow('not a connection profile export');
    });
});

test('metadata has no address and no reference to a key', () => {
    const list = [old, jev].map(x => getProfileMetadata(x, [old, jev], () => true));
    expect(JSON.stringify(list)).not.toMatch(/secret|https/);
    expect(list.map(x => [x.kind, x.canWrite, x.canDecide])).toEqual([['completion', true, true], ['decision', false, true]]);
});
