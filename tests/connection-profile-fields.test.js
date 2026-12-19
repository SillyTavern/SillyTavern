import { test, expect } from '@jest/globals';
import { compareSetups, findSharedValues, getFieldEffect, getLiveChanges, getProfileFields, isSameValue, matchesSearch } from '../public/scripts/extensions/connection-manager/manager/fields.js';

const keys = (list) => list.map(x => x.key);

test('a setting is set, cleared or left alone', () => {
    const cases = [
        ['a value', 'model', { model: 'gpt-4o' }, 'set'],
        ['a missing value', 'model', {}, 'keep'],
        ['an empty value of a setting that cannot be cleared', 'model', { model: '' }, 'keep'],
        ['an empty value of a setting that can be cleared', 'start-reply-with', { 'start-reply-with': '' }, 'clear'],
        ['a state that is off', 'instruct-state', { 'instruct-state': 'false' }, 'set'],
        ['an empty list of stopping strings', 'stop-strings', { 'stop-strings': '[]' }, 'clear'],
        ['"none" from an older version', 'prompt-post-processing', { 'prompt-post-processing': 'none' }, 'clear'],
        ['an excluded custom connection', 'custom-connection', { 'custom-connection': { version: 1, excluded: true } }, 'keep'],
    ];
    expect(cases.map(([name, key, profile]) => [name, getFieldEffect(profile, key)])).toEqual(cases.map(([name, , , expected]) => [name, expected]));
});

test('a custom connection replaces the single connection settings', () => {
    const single = keys(getProfileFields({ mode: 'cc', api: 'custom' }));
    const atomic = keys(getProfileFields({ mode: 'cc', api: 'custom', 'custom-connection': { version: 1 } }));
    expect(single).toEqual(expect.arrayContaining(['api', 'api-url', 'model']));
    expect(single).not.toContain('custom-connection');
    expect(atomic).toContain('custom-connection');
    expect(atomic).not.toEqual(expect.arrayContaining(['api']));
    expect(atomic).not.toEqual(expect.arrayContaining(['secret-id']));
});

test('a text completion profile has templates, and a chat completion profile does not', () => {
    expect(keys(getProfileFields({ mode: 'tc' }))).toEqual(expect.arrayContaining(['instruct', 'context', 'sysprompt']));
    expect(keys(getProfileFields({ mode: 'cc' }))).not.toContain('instruct');
});

test('values are compared by meaning', () => {
    expect(isSameValue('stop-strings', '', '[]')).toBe(true);
    expect(isSameValue('prompt-post-processing', 'none', '')).toBe(true);
    expect(isSameValue('model', undefined, '')).toBe(true);
    expect(isSameValue('temperature', 1, '1')).toBe(true);
    expect(isSameValue('temperature', 0, undefined)).toBe(false);
    expect(isSameValue('custom-connection', { a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(isSameValue('custom-connection', { a: 1 }, { a: 2 })).toBe(false);
});

test('only settings the profile controls count as changed', () => {
    const profile = { mode: 'cc', model: 'one', 'start-reply-with': '', exclude: ['preset'] };
    const live = { model: 'two', preset: 'Other', 'start-reply-with': 'Sure', api: 'openai' };
    expect(getLiveChanges(profile, live)).toEqual([
        { key: 'model', saved: 'one', live: 'two' },
        { key: 'start-reply-with', saved: '', live: 'Sure' },
    ]);
    expect(getLiveChanges(profile, { ...live, model: 'one', 'start-reply-with': '' })).toEqual([]);
});

test('a comparison tells leaving a setting alone apart from clearing it', () => {
    const rows = compareSetups({ model: 'a', 'start-reply-with': '' }, { model: 'a' });
    expect(rows).toEqual([
        { key: 'model', first: 'a', second: 'a', different: false },
        { key: 'start-reply-with', first: '', second: undefined, different: true },
    ]);
});

test('search finds words in any order in the name, API, model and description', () => {
    const profile = { name: 'Slow burn', api: 'openai', model: 'gpt-4o', description: 'For long evenings' };
    expect(matchesSearch(profile, 'GPT slow')).toBe(true);
    expect(matchesSearch(profile, 'evenings')).toBe(true);
    expect(matchesSearch(profile, 'slow claude')).toBe(false);
    expect(matchesSearch(profile, ' ')).toBe(true);
    expect(matchesSearch({}, 'x')).toBe(false);
});

test('shared values are found, but a preset with the same name in another mode is another preset', () => {
    const profile = { id: '1', mode: 'cc', preset: 'Default', 'api-url': 'http://localhost' };
    const others = [profile, { id: '2', mode: 'cc', preset: 'Default' }, { id: '3', mode: 'tc', preset: 'Default', 'api-url': 'http://localhost' }];
    const shared = findSharedValues(profile, others);
    expect(shared.map(({ key, profiles }) => [key, profiles.map(x => x.id)])).toEqual([['api-url', ['3']], ['preset', ['2']]]);
});
