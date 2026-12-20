import { describe, test, expect, jest, beforeAll, beforeEach } from '@jest/globals';

const isDocker = jest.fn();
const lookup = jest.fn();
const readdirSync = jest.fn();
const networkInterfaces = jest.fn();

jest.unstable_mockModule('is-docker', () => ({ default: isDocker }));
jest.unstable_mockModule('node:dns', () => ({ default: { promises: { lookup } } }));
jest.unstable_mockModule('node:fs', () => ({ default: { readdirSync } }));
jest.unstable_mockModule('node:os', () => ({ default: { networkInterfaces } }));

/** @type {import('../src/docker-networks.js').getDockerPrivateRanges} */
let getDockerPrivateRanges;

beforeAll(async () => {
    ({ getDockerPrivateRanges } = await import('../src/docker-networks.js'));
});

beforeEach(() => {
    isDocker.mockReturnValue(true);
    lookup.mockImplementation(async () => ({ address: '192.168.65.254' }));
    readdirSync.mockReturnValue(['eth0', 'lo']);
    networkInterfaces.mockReturnValue({
        lo: [{ internal: true, cidr: '127.0.0.1/8' }],
        eth0: [{ internal: false, cidr: '172.18.0.2/16' }, { internal: false, cidr: 'fe80::1/64' }],
    });
});

describe('getDockerPrivateRanges', () => {
    test('returns nothing outside of Docker', async () => {
        isDocker.mockReturnValue(false);
        await expect(getDockerPrivateRanges()).resolves.toEqual([]);
    });

    test('returns the host and the networks of the container', async () => {
        await expect(getDockerPrivateRanges()).resolves.toEqual(['192.168.65.254', '172.18.0.2/16']);
    });

    test('works without the Docker host names', async () => {
        lookup.mockRejectedValue(new Error('ENOTFOUND'));
        await expect(getDockerPrivateRanges()).resolves.toEqual(['172.18.0.2/16']);
    });

    test('leaves out the networks of the host when the container shares them', async () => {
        readdirSync.mockReturnValue(['docker0', 'eth0', 'lo']);
        await expect(getDockerPrivateRanges()).resolves.toEqual(['192.168.65.254']);
    });

    test('leaves out the networks when it cannot tell whose they are', async () => {
        readdirSync.mockImplementation(() => { throw new Error('EACCES'); });
        await expect(getDockerPrivateRanges()).resolves.toEqual(['192.168.65.254']);
    });
});
