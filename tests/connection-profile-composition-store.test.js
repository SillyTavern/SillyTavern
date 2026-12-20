import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import lodash from 'lodash';

/** The app around the module. The list of profiles is the saved one, and the events are recorded. */
const connectionManager = { selectedProfile: null, profiles: [] };
const events = [];
let lastId = 0;

jest.unstable_mockModule('../public/lib.js', () => ({ lodash }));
jest.unstable_mockModule('../public/script.js', () => ({
    event_types: { CONNECTION_PROFILE_CREATED: 'created', CONNECTION_PROFILE_UPDATED: 'updated', CONNECTION_PROFILE_DELETED: 'deleted' },
    eventSource: { emit: async (name, ...profiles) => { events.push([name, ...profiles.map(x => x.name)]); } },
    saveSettingsDebounced: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ extension_settings: { connectionManager } }));
jest.unstable_mockModule('../public/scripts/extensions/shared.js', () => ({ ConnectionManagerRequestService: {} }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: (strings, ...values) => String.raw({ raw: strings }, ...values) }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    uuidv4: () => `new-${++lastId}`,
    getUniqueName: (name, exists) => { let i = 0; while (exists(i ? `${name} (${i})` : name)) i++; return i ? `${name} (${i})` : name; },
}));

const store = await import('../public/scripts/connection-profiles/composition-store.js');
const { resolveComposition } = await import('../public/scripts/connection-profiles/composition.js');

const STORY = { id: 'story', mode: 'cc', name: 'Story', api: 'openai', model: 'gpt-4o', 'secret-id': 'key-1', preset: 'Default', exclude: [], 'x-extension': { kept: true } };
const CALM = { id: 'calm', mode: 'cc', name: 'Calm', exclude: [], values: { temperature: 0.4 } };
const WILD = { id: 'wild', mode: 'cc', name: 'Wild', exclude: [], values: { temperature: 1.4 } };
const OTHER = { ...STORY, id: 'other', name: 'Other', model: 'gpt-4o-mini', preset: 'Second' };
const JEV = { id: 'jev', name: 'Jev', kind: 'decision', protocol: 'systemone', url: 'https://decisions.test/', model: 'jev' };

const get = id => connectionManager.profiles.find(x => x.id === id);
const snapshot = () => structuredClone(connectionManager.profiles);
const valuesOf = id => lodash.mapValues(resolveComposition({ profiles: connectionManager.profiles, profileId: id }).fields, x => x.value);
/** What a Custom connection is loaded with */
const loadedOf = id => lodash.pick(resolveComposition({ profiles: connectionManager.profiles, profileId: id }).profile, ['api', 'api-url', 'secret-id', 'model', 'prompt-post-processing', 'custom-connection']);
const draft = (more = {}) => ({ name: 'Quiet', description: '', mode: 'cc', onlyFor: [], values: { temperature: 0.2 }, ...more });

function use(...profiles) {
    connectionManager.profiles = structuredClone(profiles);
    connectionManager.selectedProfile = 'story';
    events.length = 0;
    store.clearLiveLayers();
    delete connectionManager.lastOrganize;
}

beforeEach(() => use(STORY, CALM, WILD, OTHER, JEV));

describe('partial profiles', () => {
    test('a new one has only its settings, and everything else is excluded', async () => {
        const id = await store.savePartialProfile(draft({ values: { temperature: 0.2, model: 'gpt-4.1' }, stackOn: 'story' }));
        expect(get(id)).toMatchObject({ name: 'Quiet', mode: 'cc', model: 'gpt-4.1', values: { temperature: 0.2 } });
        expect(get(id).exclude).toEqual(expect.arrayContaining(['api', 'preset', 'secret-id']));
        expect(get(id).exclude).not.toContain('model');
        expect(get(id)).not.toHaveProperty('onlyFor');
        expect(get('story')).toEqual({ ...STORY, stack: [{ id: expect.any(String), profileId: id }] });
        expect(valuesOf('story')).toMatchObject({ api: 'openai', model: 'gpt-4.1', temperature: 0.2 });
        expect(events).toEqual([['created', 'Quiet'], ['updated', 'Story', 'Story']]);
    });

    test('changing one drops the settings that were unticked, and nothing else', async () => {
        use(STORY, { ...CALM, model: 'gpt-4.1', future: 1, stack: [{ id: 'a', profileId: 'wild' }], onlyFor: ['story'] }, WILD);
        const before = get('calm');
        await store.savePartialProfile(draft({ id: 'calm', name: 'Calm', values: { 'top-p': 0.5 } }));
        expect(get('calm')).toBe(before);
        expect(get('calm')).toMatchObject({ future: 1, stack: [{ id: 'a', profileId: 'wild' }], values: { 'top-p': 0.5 } });
        for (const key of ['model', 'onlyFor']) expect(get('calm')).not.toHaveProperty(key);
    });

    test('an empty name, or the one of something else, is refused', async () => {
        const before = snapshot();
        await expect(store.savePartialProfile(draft({ name: '' }))).rejects.toThrow('empty');
        await expect(store.savePartialProfile(draft({ name: 'Other' }))).rejects.toThrow('same name');
        await expect(store.savePartialProfile(draft({ name: '<None>' }))).rejects.toThrow('same name');
        expect(snapshot()).toEqual(before);
    });
});

describe('stacks', () => {
    const stackAll = async () => {
        await store.addToStack('story', 'calm');
        await store.addToStack('story', 'wild');
        return get('story').stack.map(({ id }) => `story/${id}`);
    };

    test('the last one wins, can be moved, turned off and taken out', async () => {
        const [calm, wild] = await stackAll();
        expect(valuesOf('story').temperature).toBe(1.4);
        await store.moveEntry(wild, -1);
        expect(get('story').stack.map(x => x.profileId)).toEqual(['wild', 'calm']);
        await store.saveEnabled(calm, false);
        expect(get('story').stack[1].enabled).toBe(false);
        expect(valuesOf('story').temperature).toBe(1.4);
        await store.saveEnabled(calm, true);
        expect(get('story').stack[1]).not.toHaveProperty('enabled');
        await store.removeEntry(calm);
        await store.removeEntry(wild);
        expect(get('story')).toEqual(STORY);
        expect(get('calm')).toEqual(CALM);
    });

    test('cycles, decision models and places that are gone are refused without a change', async () => {
        await store.addToStack('story', 'calm');
        const before = snapshot();
        await expect(store.addToStack('calm', 'story')).rejects.toThrow('itself');
        await expect(store.addToStack('story', 'story')).rejects.toThrow('itself');
        await expect(store.addToStack('story', 'jev')).rejects.toThrow('cannot be on top');
        await expect(store.removeEntry('story/gone')).rejects.toThrow('no longer exists');
        expect(snapshot()).toEqual(before);
    });

    test('undo brings back exactly what was saved, but not over a newer change', async () => {
        const before = snapshot();
        const undo = await store.addToStack('story', 'calm');
        await undo();
        expect(snapshot()).toEqual(before);

        const late = await store.addToStack('story', 'calm');
        get('story').model = 'changed-since';
        const newer = snapshot();
        await expect(late()).rejects.toThrow('Cannot undo');
        expect(snapshot()).toEqual(newer);
    });
});

describe('on top for now', () => {
    test('nothing is saved until it is kept, and another selected profile starts without it', async () => {
        const before = snapshot();
        store.stackForNow('wild');
        const path = `live/${store.getLiveLayers().stack[0].id}`;
        store.setLiveEnabled(path, false);
        expect(snapshot()).toEqual(before);

        const undo = await store.keepEntry(path);
        const [link] = get('story').stack;
        expect(link.profileId).toBe('wild');
        expect(store.getLiveLayers()).toEqual({ stack: [], choices: {}, enabled: { [`story/${link.id}`]: false } });
        await undo();
        expect(snapshot()).toEqual(before);
        expect(store.getLiveLayers().stack).toHaveLength(1);

        connectionManager.selectedProfile = 'other';
        expect(store.getLiveLayers()).toEqual({ stack: [], choices: {}, enabled: {} });
    });

    test('it is saved with the current settings, which already have its values', () => {
        store.stackForNow('wild');
        const layers = store.getLiveLayers();
        Object.assign(connectionManager, JSON.parse(JSON.stringify(connectionManager)));
        expect(store.getLiveLayers()).toEqual(layers);
        store.clearLiveLayers();
        expect(connectionManager).not.toHaveProperty('liveLayers');
    });
});

describe('undo of a suggestion', () => {
    const reload = () => Object.assign(connectionManager, JSON.parse(JSON.stringify(connectionManager)));

    const suggestions = {
        connection: { count: 2, change: () => store.shareConnection(['story', 'other']) },
        variant: { count: 1, change: () => store.addVariantAsPartial('story', 'other') },
    };
    for (const [type, { count, change }] of Object.entries(suggestions)) {
        test(`${type}: it still works after a reload`, async () => {
            const before = snapshot();
            await change();
            reload();
            expect(store.getLastOrganize()).toEqual({ type, count });
            const after = snapshot();
            const redo = await store.undoLastOrganize();
            expect(snapshot()).toEqual(before);
            expect(store.getLastOrganize()).toBeNull();
            await redo();
            expect(snapshot()).toEqual(after);
        });
    }

    test('a newer change ends it, and no copy of the profiles stays behind', async () => {
        await store.shareConnection(['story', 'other']);
        get('other').model = 'newer';
        expect(store.getLastOrganize()).toBeNull();
        expect(connectionManager).not.toHaveProperty('lastOrganize');
        await expect(store.undoLastOrganize()).rejects.toThrow('Cannot undo');
    });
});

describe('shared connections', () => {
    test('the model stays on the same server, and an own copy restores the connection', async () => {
        await store.setSharedConnection('other', 'story');
        expect(get('other')).toMatchObject({ connectionProfileId: 'story', model: 'gpt-4o-mini', preset: 'Second' });
        expect(get('other')).not.toHaveProperty('secret-id');
        get('story')['secret-id'] = 'key-2';
        expect(valuesOf('other')).toMatchObject({ api: 'openai', 'secret-id': 'key-2', model: 'gpt-4o-mini' });

        await store.setSharedConnection('other', '');
        expect(get('other')).not.toHaveProperty('connectionProfileId');
        expect(get('other')).toMatchObject({ api: 'openai', 'secret-id': 'key-2', model: 'gpt-4o-mini' });
        expect(get('other').exclude).not.toContain('api');
    });

    test('the model of another server does not stay', async () => {
        use(STORY, { ...OTHER, api: 'claude', model: 'claude-sonnet-4-5' });
        await store.setSharedConnection('other', 'story');
        expect(valuesOf('other')).toMatchObject({ api: 'openai', model: 'gpt-4o' });
    });

    test('sharing is refused if a profile would be loaded differently', async () => {
        use(STORY, OTHER, { ...OTHER, id: 'lookalike', name: 'Lookalike', 'secret-id': 'key-9' });
        const before = snapshot();
        await expect(store.shareConnection(['story', 'other', 'lookalike'])).rejects.toThrow('Lookalike');
        expect(snapshot()).toEqual(before);

        const [story, other] = [valuesOf('story'), valuesOf('other')];
        const undo = await store.shareConnection(['story', 'other']);
        expect([valuesOf('story'), valuesOf('other')]).toEqual([story, other]);
        await undo();
        expect(snapshot()).toEqual(before);
    });

    test('a profile cannot share in a circle, or with another type of API', async () => {
        use(STORY, OTHER, { id: 'local', mode: 'tc', name: 'Local', api: 'llamacpp', exclude: [] });
        await store.setSharedConnection('other', 'story');
        await expect(store.setSharedConnection('story', 'other')).rejects.toThrow('own connection');
        await expect(store.setSharedConnection('story', 'story')).rejects.toThrow('own connection');
        await expect(store.setSharedConnection('story', 'local')).rejects.toThrow('same API type');
    });

    test('a Custom connection keeps all its parts', async () => {
        const unit = { version: 1, settings: { custom_url: 'http://127.0.0.1:1/v1', custom_model: 'a', custom_prompt_post_processing: 'strict' } };
        const custom = { ...STORY, api: 'custom', 'api-url': 'http://127.0.0.1:1/v1', model: 'a', 'prompt-post-processing': 'strict', 'custom-connection': unit };
        use(custom, { ...custom, id: 'other', name: 'Other' });
        const before = loadedOf('other');
        await store.shareConnection(['story', 'other']);
        expect(get('other')).not.toHaveProperty('custom-connection');
        expect(loadedOf('other')).toEqual(before);
        await store.setSharedConnection('other', '');
        expect(get('other')['custom-connection']).toEqual(unit);
        expect(loadedOf('other')).toEqual(before);
    });
});

test('the differences of a similar profile become a partial profile that is off', async () => {
    const [before, story] = [snapshot(), valuesOf('story')];
    const undo = await store.addVariantAsPartial('story', 'other');
    const [link] = get('story').stack;
    expect(link.enabled).toBe(false);
    expect(get(link.profileId)).toMatchObject({ name: 'Other (partial)', model: 'gpt-4o-mini', preset: 'Second', onlyFor: ['story'] });
    expect(get(link.profileId)).not.toHaveProperty('api');
    expect(valuesOf('story')).toEqual(story);
    await store.saveEnabled(`story/${link.id}`, true);
    expect(valuesOf('story')).toEqual(valuesOf('other'));
    await store.saveEnabled(`story/${link.id}`, false);
    await undo();
    expect(snapshot()).toEqual(before);
});

test('deleting an unselected profile leaves the references to it', async () => {
    await store.addToStack('story', 'calm');
    await store.deleteUnselectedProfile('calm');
    expect(get('calm')).toBeUndefined();
    expect(get('story').stack).toHaveLength(1);
    await expect(store.deleteUnselectedProfile('story')).rejects.toThrow('Connection Manager');
});
