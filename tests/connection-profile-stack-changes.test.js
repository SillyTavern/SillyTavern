import { describe, expect, test } from '@jest/globals';
import { resolveComposition } from '../public/scripts/connection-profiles/composition.js';
import { getReleasedSettings, getStackChange, keepManualChanges, rememberReplaced, separateOwnSettings } from '../public/scripts/extensions/connection-manager/stack-changes.js';

const base = { mode: 'cc', exclude: [] };
const claude = { ...base, id: 'claude', name: 'Claude', api: 'claude', model: 'claude-x', 'secret-id': 'claude-key' };
const partials = [
    { ...base, id: 'precise', name: 'Precise', values: { temperature: 0.2 } },
    { ...base, id: 'stop', name: 'Stop', 'stop-strings': '["END"]' },
    { ...base, id: 'model', name: 'Model', model: 'gpt-y' },
    { ...base, id: 'preset', name: 'Preset', preset: 'Other' },
    claude,
];
const story = {
    ...base, id: 'story', name: 'Story', api: 'openai', model: 'gpt-x', 'secret-id': 'openai-key', preset: 'Prose',
    stack: partials.map(({ id }) => ({ id, profileId: id, enabled: false })),
};
const unit = (model = 'local-x') => ({ version: 1, credential: { mode: 'none' }, settings: { custom_url: 'http://local/v1', custom_model: model, custom_prompt_post_processing: '' } });
const local = { ...base, id: 'local', name: 'Local', api: 'custom', model: 'local-x', 'custom-connection': unit() };

const on = (...ids) => ({ enabled: Object.fromEntries(ids.map(id => [`story/${id}`, true])) });
const resolve = (live, profiles = [story, ...partials]) => resolveComposition({ profiles, profileId: 'story', live });
const change = (from, to, more = {}) => getStackChange({ before: resolve(from), after: resolve(to), mode: 'cc', ...more });

describe('what changes', () => {
    test('a partial profile only sets its own settings', () => {
        expect(change({}, on('precise'))).toEqual({ mode: 'cc', values: { temperature: 0.2 } });
        expect(change(on('precise'), on('precise', 'stop'))).toEqual({ mode: 'cc', 'stop-strings': '["END"]' });
        expect(change({}, on('model'))).toEqual({ mode: 'cc', model: 'gpt-y' });
        expect(change(on('stop'), on('stop'))).toBeNull();
    });

    test('turning it off brings back what was there before, or the value of the preset', () => {
        const replaced = { values: { temperature: 0.9, 'stop-strings': '' } };
        expect(change(on('precise', 'stop'), {}, { replaced, presetValues: { temperature: 1 } })).toEqual({ mode: 'cc', values: { temperature: 0.9 }, 'stop-strings': '' });
        expect(change(on('precise'), {}, { presetValues: { temperature: 1 } })).toEqual({ mode: 'cc', values: { temperature: 1 } });
        expect(change(on('stop'), {})).toBeNull();
    });

    test('another API brings its whole connection', () => {
        expect(change({}, on('claude'))).toEqual({ mode: 'cc', api: 'claude', model: 'claude-x', 'secret-id': 'claude-key' });
        expect(change(on('claude'), {})).toEqual({ mode: 'cc', api: 'openai', model: 'gpt-x', 'secret-id': 'openai-key' });
    });

    test('another model on a Custom connection keeps it in one piece', () => {
        const profiles = [{ ...local, id: 'story', stack: story.stack }, ...partials];
        const result = getStackChange({ before: resolve({}, profiles), after: resolve(on('model'), profiles), mode: 'cc' });
        expect(result['custom-connection']).toEqual(unit('gpt-y'));
    });

    test('another preset also sets the generation settings and the connection again', () => {
        expect(change(on('precise'), on('precise', 'preset'), { presetValues: { temperature: 1 } }))
            .toEqual({ mode: 'cc', api: 'openai', model: 'gpt-x', 'secret-id': 'openai-key', preset: 'Other', values: { temperature: 0.2 } });
        expect(change(on('precise', 'preset'), {}, { presetValues: { temperature: 1 } })).not.toHaveProperty('values');
    });

    test('without a connection of its own, the profile gets the one back that was replaced', () => {
        const setup = { mode: 'tc', values: { api: 'koboldcpp', 'api-url': 'http://kobold', model: 'k', temperature: 1 }, presetValues: {} };
        const profiles = [{ ...base, id: 'story', name: 'Story', stack: story.stack, 'stop-strings': '["MINE"]' }, ...partials];
        const [before, after] = [resolve({}, profiles), resolve(on('claude'), profiles)];
        const replaced = rememberReplaced({ before, after, setup });
        expect(replaced).toEqual({ mode: 'tc', values: { api: 'koboldcpp', 'api-url': 'http://kobold', model: 'k' } });
        expect(getStackChange({ before: after, after: before, mode: 'cc', replaced })).toEqual({ mode: 'tc', api: 'koboldcpp', 'api-url': 'http://kobold', model: 'k', 'stop-strings': '["MINE"]' });
    });
});

describe('manual changes', () => {
    const keep = (values, from, to) => Object.keys(keepManualChanges({ mode: 'cc', values }, resolve(from), resolve(to)).values);

    test('stay, unless the action sets the same setting', () => {
        expect(keep({ temperature: 0.7, streaming: false }, {}, on('precise'))).toEqual(['streaming']);
        expect(keep({ temperature: 0.7 }, {}, on('stop'))).toEqual(['temperature']);
        expect(keep({ temperature: 0.7 }, on('precise'), {})).toEqual(['temperature']);
        expect(keep({ temperature: 0.7, 'stop-strings': '[]' }, {}, on('preset'))).toEqual(['stop-strings']);
    });

    test('never mix two servers', () => {
        expect(keep({ model: 'gpt-z' }, {}, on('claude'))).toEqual([]);
        const own = { api: 'mistralai', model: 'mistral-x', 'secret-id': 'mistral-key' };
        expect(keep(own, {}, on('model'))).toEqual(Object.keys(own));
        expect(keep(own, {}, on('claude'))).toEqual([]);
        const live = { ...on('model'), mode: 'cc', values: own };
        expect(resolve(live).profile).toMatchObject(own);
    });
});

describe('what is remembered', () => {
    const setup = { mode: 'cc', values: { temperature: 0.9, 'stop-strings': '["MINE"]', model: 'gpt-x' }, presetValues: {} };

    test('the values that a profile on top replaces, until it is off', () => {
        const first = rememberReplaced({ before: resolve({}), after: resolve(on('precise')), setup });
        expect(first.values).toEqual({ temperature: 0.9 });
        const now = { ...setup, values: { ...setup.values, temperature: 0.2 } };
        expect(rememberReplaced({ before: resolve(on('precise')), after: resolve(on('precise', 'stop')), setup: now, replaced: first }).values).toEqual({ temperature: 0.9, 'stop-strings': '["MINE"]' });
        expect(rememberReplaced({ before: resolve(on('precise')), after: resolve({}), setup: now, replaced: first }).values).toEqual({});
    });

    test('a setting that was changed by hand and then saved as a partial profile goes back to the preset', () => {
        const changed = { ...setup, values: { ...setup.values, temperature: 0.2 }, presetValues: { temperature: 1 } };
        const replaced = rememberReplaced({ before: resolve({}), after: resolve(on('precise')), setup: changed });
        expect(replaced.values).toEqual({});
        expect(change(on('precise'), {}, { replaced, presetValues: changed.presetValues })).toEqual({ mode: 'cc', values: { temperature: 1 } });
    });

    test('loading a profile remembers what neither it nor its preset replaces', () => {
        expect(rememberReplaced({ before: resolve({}), after: resolve(on('precise', 'stop', 'model')), setup, isLoading: true }).values).toEqual({ 'stop-strings': '["MINE"]' });
    });
});

test('the next profile does not inherit what the last stack set', () => {
    const next = { ...base, id: 'next', name: 'Next', preset: 'Prose' };
    const release = (values, after = next) => getReleasedSettings({
        before: resolve(on('precise', 'stop')),
        after: resolveComposition({ profiles: [after], profileId: 'next' }),
        setup: { mode: 'cc', values: { preset: 'Prose', temperature: 0.2, 'stop-strings': '["END"]', ...values }, presetValues: { temperature: 1 } },
        replaced: { values: { 'stop-strings': '["MINE"]' } },
    });
    expect(release({})).toEqual({ temperature: 1, 'stop-strings': '["MINE"]' });
    expect(release({ temperature: 0.7 })).toEqual({ 'stop-strings': '["MINE"]' });
    expect(release({}, { ...next, preset: 'Other', 'stop-strings': '' })).toEqual({});
});

describe('updating a profile from the current setup', () => {
    const profiles = [story, ...partials];
    const live = on('model', 'stop', 'precise');
    const composition = resolve(live, profiles);
    const setup = { mode: 'cc', values: { api: 'openai', model: 'gpt-y', 'secret-id': 'openai-key', preset: 'Prose', 'stop-strings': '["END"]', temperature: 0.2 }, presetValues: {} };
    const read = { ...story, model: 'gpt-y', 'stop-strings': '["END"]' };

    test('saves nothing that comes from a profile on top', () => {
        expect(separateOwnSettings({ saved: story, read, setup, composition })).toEqual({ profile: story, skipped: [] });
    });

    test('saves own changes, and reports those that the profile on top would undo', () => {
        const changed = { ...setup, values: { ...setup.values, preset: 'Mine', 'stop-strings': '["X"]', temperature: 0.5 } };
        const result = separateOwnSettings({ saved: story, read: { ...read, preset: 'Mine', 'stop-strings': '["X"]' }, setup: changed, composition });
        expect(result.profile).toEqual({ ...story, preset: 'Mine' });
        expect(result.skipped).toEqual([{ key: 'temperature', path: 'story/precise' }, { key: 'stop-strings', path: 'story/stop' }]);
    });

    test('saves a generation setting that the profile has', () => {
        const saved = { ...story, values: { 'top-p': 0.9 } };
        const result = separateOwnSettings({ saved, read: saved, setup: { ...setup, values: { ...setup.values, 'top-p': 0.8, streaming: true } }, composition: resolve({}, [saved, ...partials]) });
        expect(result.profile.values).toEqual({ 'top-p': 0.8 });
    });

    test('keeps a shared Custom connection, and only saves another model', () => {
        const saved = { ...base, id: 'story', name: 'Story', connectionProfileId: 'local', exclude: ['api', 'custom-connection'] };
        const shared = resolve({}, [saved, local]);
        // This is what reading the setup gives for an excluded connection
        const readShared = { ...saved, api: 'custom', model: 'local-x', 'custom-connection': { version: 1, excluded: true } };
        const own = { mode: 'cc', values: { api: 'custom', model: 'local-x', 'custom-connection': unit() }, presetValues: {} };
        expect(separateOwnSettings({ saved, read: readShared, setup: own, composition: shared })).toEqual({ profile: saved, skipped: [] });

        const withModel = { ...own, values: { ...own.values, model: 'local-y', 'custom-connection': unit('local-y') } };
        expect(separateOwnSettings({ saved, read: { ...readShared, model: 'local-y' }, setup: withModel, composition: shared }).profile).toEqual({ ...saved, model: 'local-y' });

        const elsewhere = { ...own, values: { api: 'claude', model: 'claude-x' } };
        expect(separateOwnSettings({ saved, read: { ...saved, model: 'claude-x' }, setup: elsewhere, composition: shared })).toEqual({ profile: saved, skipped: [{ key: 'api', path: 'story/connection' }] });
    });
});
