import { EventEmitter } from 'node:events';
import process from 'node:process';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

/** What was started, the newest last */
let children;

jest.unstable_mockModule('node:child_process', () => ({
    spawn: (program, args, options) => {
        const child = Object.assign(new EventEmitter(), { args, env: options.env, stdin: new PassThrough(), stdout: new PassThrough() });
        child.stdin.on('finish', () => child.emit('close', 0));
        children.push(child);
        return child;
    },
}));
const { installation, startHelper } = await import('../src/memory/installation.js');

describe('the installation of Hindsight', () => {
    const { env } = process;
    const settle = () => new Promise(resolve => setTimeout(resolve, 10));

    beforeEach(() => {
        ['info', 'warn'].forEach(name => jest.spyOn(console, name).mockImplementation(() => { }));
        process.env = { PATH: 'path' };
        global.DATA_ROOT = '/data';
        children = [];
    });

    afterEach(async () => {
        await installation.cancel();
        process.env = env;
        jest.restoreAllMocks();
    });

    test('is only changed after every Hindsight was stopped, and not twice at once', async () => {
        let setStopped;
        const stopAll = jest.fn(() => new Promise(resolve => { setStopped = resolve; }));
        const onInstalled = jest.fn();
        installation.install(stopAll, onInstalled);
        await installation.remove(stopAll);
        await settle();
        expect(stopAll).toHaveBeenCalledTimes(1);
        expect(children).toHaveLength(0);
        setStopped();
        await settle();
        expect(children.map(x => x.args[1])).toEqual(['install']);
        expect(onInstalled).not.toHaveBeenCalled();
        children[0].emit('close', 0);
        await settle();
        expect(onInstalled).toHaveBeenCalledTimes(1);
    });

    test('can be cancelled before it starts', async () => {
        let setStopped;
        const onInstalled = jest.fn();
        installation.install(() => new Promise(resolve => { setStopped = resolve; }), onInstalled);
        const cancelled = installation.cancel();
        setStopped();
        await cancelled;
        expect(children).toHaveLength(0);
        expect(onInstalled).not.toHaveBeenCalled();
    });

    test('does not use the settings of another Hindsight', () => {
        process.env.HINDSIGHT_API_DATABASE_URL = 'postgresql://shared';
        startHelper(['run'], () => { }, { HINDSIGHT_API_LLM_MODEL: 'model' });
        expect(children[0].env).toEqual({ PATH: 'path', HINDSIGHT_API_LLM_MODEL: 'model' });
    });

    test('is downloaded through the proxy of SillyTavern', async () => {
        process.env.all_proxy = 'http://proxy:8080';
        startHelper(['install'], () => { });
        expect(children[0].env).toMatchObject({ HTTPS_PROXY: 'http://proxy:8080', NODE_USE_ENV_PROXY: '1' });
        process.env.all_proxy = 'socks5://proxy:1080';
        installation.install(async () => { }, () => { });
        await settle();
        expect(children).toHaveLength(1);
        expect(console.warn).toHaveBeenCalledWith('Memory:', expect.stringContaining('HTTP proxies'));
    });
});
