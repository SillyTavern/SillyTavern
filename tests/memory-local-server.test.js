import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

/** What the helper was started with, the newest last */
let helpers;
let isInstalled;

jest.unstable_mockModule('../src/memory/installation.js', () => ({
    installation: { getState: async () => ({ state: isInstalled ? 'installed' : 'missing' }) },
    startHelper: (args, onMessage, env) => {
        const helper = { args, onMessage, env, isStopped: false };
        helper.ended = new Promise(resolve => { helper.end = resolve; });
        helper.stop = () => { helper.isStopped = true; helper.end(''); };
        helpers.push(helper);
        return helper;
    },
}));
const { LocalHindsight } = await import('../src/memory/local-server.js');

describe('the Hindsight that SillyTavern starts', () => {
    let relay;
    let local;
    const settle = () => new Promise(resolve => setTimeout(resolve, 10));

    beforeEach(() => {
        ['info', 'warn'].forEach(name => jest.spyOn(console, name).mockImplementation(() => { }));
        helpers = [];
        isInstalled = true;
        relay = { start: jest.fn(async () => ({ url: 'http://relay', password: 'secret' })), stop: jest.fn(), problem: '' };
        local = new LocalHindsight({ directory: '/memory', relay });
    });

    afterEach(() => jest.restoreAllMocks());

    test('is started once, and stopped together with its language model', async () => {
        expect(local.getConnection()).toBeNull();
        expect(local.getConnection()).toBeNull();
        await settle();
        expect(helpers).toHaveLength(1);
        expect(helpers[0].args).toEqual(['run', '--data', '/memory']);
        expect(helpers[0].env).toMatchObject({ HINDSIGHT_API_LLM_BASE_URL: 'http://relay', HINDSIGHT_API_LLM_API_KEY: 'secret' });
        expect(local.isStarting).toBe(true);
        helpers[0].onMessage({ type: 'starting' });
        helpers[0].onMessage({ type: 'ready', url: 'http://hindsight', key: 'key' });
        await settle();
        expect(local.isStarting).toBe(false);
        expect(local.getConnection()).toEqual({ url: 'http://hindsight', key: 'key' });
        await local.stop();
        expect(helpers[0].isStopped).toBe(true);
        expect(relay.stop).toHaveBeenCalled();
    });

    test('says why it does not run, and is tried again', async () => {
        isInstalled = false;
        local.getConnection();
        await settle();
        expect(() => local.getConnection()).toThrow('not installed');
        isInstalled = true;
        local.getConnection();
        await settle();
        helpers[0].end('No space left');
        await settle();
        expect(() => local.getConnection()).toThrow('No space left');
        expect(local.getConnection()).toBeNull();
        await settle();
        expect(helpers).toHaveLength(2);
    });

    test('is started again after it has crashed', async () => {
        local.getConnection();
        await settle();
        helpers[0].onMessage({ type: 'ready', url: 'http://hindsight', key: 'key' });
        await settle();
        helpers[0].end('It has ended (1)');
        await settle();
        expect(relay.stop).toHaveBeenCalled();
        expect(local.getConnection()).toBeNull();
        await settle();
        helpers[1].onMessage({ type: 'ready', url: 'http://another', key: 'key' });
        await settle();
        expect(local.getConnection()).toEqual({ url: 'http://another', key: 'key' });
    });

    test('can be stopped while it starts', async () => {
        local.getConnection();
        await local.stop();
        expect(helpers.every(x => x.isStopped)).toBe(true);
        local.getConnection();
        await settle();
        const { onMessage } = helpers.at(-1);
        await local.stop();
        onMessage({ type: 'ready', url: 'http://late', key: 'key' });
        expect(local.isStarting).toBe(false);
        expect(local.getConnection()).toBeNull();
        await local.stop();
    });
});
