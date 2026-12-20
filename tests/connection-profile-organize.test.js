import { test, expect } from '@jest/globals';
import { findConnectionGroups, findSuggestions, findVariants } from '../public/scripts/extensions/connection-manager/manager/organize.js';

const local = (id, more = {}) => ({ id, mode: 'tc', name: `Profile ${id}`, api: 'koboldcpp', 'api-url': 'http://geralt:5001', model: 'qwen-14b', preset: 'Roleplay', ...more });

test('ten profiles on one server can share it, whatever model and preset they use', () => {
    const profiles = [
        ...['1', '2', '3', '4', '5'].map(id => local(id)),
        local('6', { preset: 'Climax' }), local('7', { preset: 'Climax' }),
        local('8', { model: 'qwen-32b' }), local('9', { model: 'qwen-32b' }),
        local('10', { model: undefined }),
    ];
    const [group, ...rest] = findConnectionGroups(profiles);
    expect(group.members).toHaveLength(10);
    expect(group.separate).toEqual([]);
    expect(rest).toEqual([]);
});

test('another key, proxy or parameter keeps a profile separate, and the reason is named', () => {
    const profiles = [
        local('1', { 'secret-id': 'key-a' }), local('2', { 'secret-id': 'key-a' }),
        local('other-key', { 'secret-id': 'key-b' }), local('no-key'),
        local('proxy', { 'secret-id': 'key-a', proxy: 'Work' }),
        local('other-server', { 'secret-id': 'key-a', 'api-url': 'http://ciri:5001' }),
    ];
    expect(findConnectionGroups(profiles)).toEqual([{
        type: 'connection', id: 'connection:1,2', members: ['1', '2'],
        separate: [{ id: 'other-key', because: ['secret-id'] }, { id: 'no-key', because: ['secret-id'] }, { id: 'proxy', because: ['proxy'] }],
    }]);
});

test('clearing a setting is not the same as leaving it alone', () => {
    expect(findConnectionGroups([local('1', { 'additional-parameters': '' }), local('2')])).toEqual([]);
});

test('similar names or addresses are no reason to share', () => {
    expect(findConnectionGroups([local('1'), local('2', { 'api-url': 'http://geralt:5001/v1' }), local('3', { api: 'ooba' })])).toEqual([]);
});

test('profiles without an API and excluded connections are never grouped', () => {
    const profiles = [{ id: '1', mode: 'cc', model: 'x' }, { id: '2', mode: 'cc', model: 'x' }, { id: '3', mode: 'cc', api: 'custom', 'custom-connection': { version: 1, excluded: true } }, { id: '4', mode: 'cc', api: 'custom', 'custom-connection': { version: 1, excluded: true } }];
    expect(findConnectionGroups(profiles)).toEqual([]);
});

test('a custom connection is shared only if everything but the model is equal', () => {
    const custom = (id, model, credential) => ({ id, mode: 'cc', api: 'custom', 'custom-connection': { version: 1, provider: null, auth: { mode: 'bearer' }, credential, models: [], settings: { custom_url: 'https://one.example/v1', custom_model: model } } });
    const key = { mode: 'reference', id: 'k1', endpoint: 'https://one.example/v1' };
    const [group] = findConnectionGroups([custom('1', 'small', key), custom('2', 'large', key), custom('3', 'small', { ...key, id: 'k2' })]);
    expect(group.members).toEqual(['1', '2']);
    expect(group.separate).toEqual([{ id: '3', because: ['custom-connection'] }]);
});

test('a connection is not suggested if sharing it would be refused', () => {
    const unit = { version: 1, settings: { custom_url: 'https://one.example/v1', custom_model: 'a' } };
    const custom = (id, more) => ({ id, mode: 'cc', api: 'custom', model: 'a', 'custom-connection': unit, ...more });
    const router = (id, providers) => ({ id, mode: 'cc', api: 'openrouter', model: 'a', 'openrouter-providers': providers });
    // One clears the additional parameters, the other one was saved by a version that did not know them
    expect(findConnectionGroups([custom('new', { 'additional-parameters': '' }), custom('old')])).toEqual([]);
    expect(findConnectionGroups([router('1', '["One"]'), router('2', '["Two"]')])).toEqual([]);
});

test('profiles that differ in a few settings are variants of one of them', () => {
    const profiles = [local('base'), local('big', { model: 'qwen-32b' }), local('wild', { preset: 'Climax', 'start-reply-with': 'So,' }), { id: 'cloud', mode: 'cc', api: 'openai', model: 'gpt-4o' }];
    expect(findVariants(profiles)).toEqual([{
        type: 'variant', id: 'variant:base,big,wild', base: 'base',
        variants: [{ id: 'big', differences: ['model'] }, { id: 'wild', differences: ['preset', 'start-reply-with'] }],
    }]);
});

test('a profile with another key or server is not a variant', () => {
    expect(findVariants([local('1'), local('key', { 'secret-id': 'b' }), local('server', { 'api-url': 'http://ciri:5001' })])).toEqual([]);
});

test('a decision or adaptive profile is not a variant of a writer', () => {
    expect(findVariants([local('1'), local('2', { kind: 'decision' }), local('3', { kind: 'adaptive' })])).toEqual([]);
});

test('a partial profile is not a variant, and a shared connection counts like an own one', () => {
    const calm = { id: 'calm', mode: 'tc', name: 'Calm', values: { temperature: 0.4 }, exclude: ['api', 'model', 'preset'] };
    const shared = { id: 'shared', mode: 'tc', name: 'Shared', connectionProfileId: 'base', model: 'qwen-32b', preset: 'Roleplay', exclude: ['api', 'api-url', 'secret-id'] };
    expect(findVariants([calm, { ...calm, id: 'calm-2' }, local('base'), shared])).toEqual([expect.objectContaining({ base: 'base', variants: [{ id: 'shared', differences: ['model'] }] })]);
});

test('other generation settings are a difference', () => {
    const [{ variants }] = findVariants([local('1', { values: { temperature: 1 } }), local('2', { values: { temperature: 0.4 } })]);
    expect(variants).toEqual([{ id: '2', differences: ['temperature'] }]);
});

test('dismissed suggestions come back only when their members change, and nothing is modified', () => {
    const profiles = [local('1'), local('2')].map(Object.freeze);
    const dismissed = findSuggestions(profiles).map(x => x.id);
    expect(dismissed).toEqual(['connection:1,2', 'variant:1,2']);
    expect(findSuggestions(profiles, dismissed)).toEqual([]);
    expect(findSuggestions([...profiles, local('3')], dismissed)).toHaveLength(2);
});

test('a library of 500 profiles is analyzed quickly', () => {
    const profiles = Array.from({ length: 500 }, (_, index) => local(String(index), { model: `m${index % 50}`, preset: `p${index % 7}` }));
    const start = performance.now();
    findSuggestions(profiles);
    expect(performance.now() - start).toBeLessThan(2000);
});
