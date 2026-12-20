/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { describe, test, expect, jest, beforeAll, beforeEach, afterAll } from '@jest/globals';

const mockNetConnect = jest.fn(() => ({ type: 'net-socket' }));
const mockTlsConnect = jest.fn(() => ({ type: 'tls-socket' }));
const mockLookup = jest.fn();
const { isIP } = await import('node:net');

jest.unstable_mockModule('node:net', () => ({
    default: { connect: mockNetConnect, isIP },
}));

jest.unstable_mockModule('node:tls', () => ({
    default: { connect: mockTlsConnect },
}));

jest.unstable_mockModule('node:dns', () => ({
    default: { promises: { lookup: mockLookup } },
}));

jest.unstable_mockModule('../src/util.js', () => ({
    color: {
        red: text => text,
        green: text => text,
        blue: text => text,
        yellow: text => text,
    },
}));

jest.unstable_mockModule('../src/express-common.js', () => ({
    filterValidIpPatterns: patterns => patterns,
}));

/** @type {import('../src/private-request-filter.js').default} */
let initPrivateRequestFilter;
/** @type {import('../src/private-request-filter.js').getUntrustedRequestAgent} */
let getUntrustedRequestAgent;
/** @type {import('../src/private-request-filter.js').createAgentSelector} */
let createAgentSelector;
/** @type {import('../src/private-request-filter.js').resolvePrivateRequestFilterState} */
let resolvePrivateRequestFilterState;
/** @type {import('../src/private-request-filter.js').checkPrivateRequestUrl} */
let checkPrivateRequestUrl;
/** @type {import('../src/private-request-filter.js').isPrivateRequestFilterEnabled} */
let isPrivateRequestFilterEnabled;
/** @type {import('node:http').default} */
let http;
/** @type {import('node:https').default} */
let https;
let originalHttpGlobalAgent;
let originalHttpsGlobalAgent;

beforeAll(async () => {
    ({ default: initPrivateRequestFilter, createAgentSelector, getUntrustedRequestAgent, resolvePrivateRequestFilterState, checkPrivateRequestUrl, isPrivateRequestFilterEnabled } = await import('../src/private-request-filter.js'));
    ({ default: http } = await import('node:http'));
    ({ default: https } = await import('node:https'));
    originalHttpGlobalAgent = http.globalAgent;
    originalHttpsGlobalAgent = https.globalAgent;
});

beforeEach(() => {
    mockNetConnect.mockClear();
    mockTlsConnect.mockClear();
    mockLookup.mockReset();
    http.globalAgent = originalHttpGlobalAgent;
    https.globalAgent = originalHttpsGlobalAgent;
});

afterAll(() => {
    http.globalAgent = originalHttpGlobalAgent;
    https.globalAgent = originalHttpsGlobalAgent;
});

function initAgent({ privateAddressWhitelist = [], allowUnresolvedHosts = false, enabled = true, requestProxyEnabled = false } = {}) {
    initPrivateRequestFilter({
        listen: false,
        mode: enabled,
        privateAddressWhitelist,
        logBlocked: false,
        logAllowed: false,
        allowUnresolvedHosts,
        requestProxyEnabled,
    });

    return http.globalAgent;
}

describe('private request filter', () => {
    test('allows direct private IP requests only when whitelisted', async () => {
        const agent = initAgent({ privateAddressWhitelist: ['127.0.0.0/8'] });
        await agent.connect({}, { host: '127.0.0.1', secureEndpoint: false });

        expect(mockNetConnect).toHaveBeenCalledWith(expect.objectContaining({ host: '127.0.0.1' }));

        const blockedAgent = initAgent({ privateAddressWhitelist: [] });
        await expect(blockedAgent.connect({}, { host: '127.0.0.1', secureEndpoint: false }))
            .rejects
            .toThrow('Blocked request to private IP address: 127.0.0.1');
    });

    test.each([
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '0:0:0:0:0:ffff:c0a8:108',
        '::ffff:169.254.169.254',
        '64:ff9b::7f00:1',
        '64:ff9b::10.0.0.1',
        '0.0.0.0',
        '0.1.2.3',
        '::',
        '100.64.0.1',
    ])('blocks the private address form %s', async (address) => {
        const agent = initAgent();

        await expect(agent.connect({}, { host: address, secureEndpoint: false }))
            .rejects
            .toThrow(`Blocked request to private IP address: ${address}`);

        mockLookup.mockResolvedValue({ address });
        await expect(agent.connect({}, { host: 'example.com', secureEndpoint: false }))
            .rejects
            .toThrow(`Blocked request to private IP address: ${address}`);
        expect(mockNetConnect).not.toHaveBeenCalled();
    });

    test.each([
        '::ffff:93.184.216.34',
        '64:ff9b::5db8:d822',
        '2001:4860:4860::8888',
        '100.128.0.1',
        '1.0.0.1',
    ])('connects to the public address form %s as given', async (address) => {
        const agent = initAgent();

        await agent.connect({}, { host: address, secureEndpoint: false });

        expect(mockNetConnect).toHaveBeenCalledWith(expect.objectContaining({ host: address }));
    });

    test('applies the whitelist to the IPv4 address carried by an IPv6 address', async () => {
        const agent = initAgent({ privateAddressWhitelist: ['127.0.0.0/8'] });

        await agent.connect({}, { host: '::ffff:127.0.0.1', secureEndpoint: false });
        expect(mockNetConnect).toHaveBeenCalledWith(expect.objectContaining({ host: '::ffff:127.0.0.1' }));

        await expect(agent.connect({}, { host: '::ffff:10.0.0.1', secureEndpoint: false }))
            .rejects
            .toThrow('Blocked request to private IP address: ::ffff:10.0.0.1');
    });

    test('resolves hostnames and blocks when DNS returns private IP', async () => {
        mockLookup.mockResolvedValue({ address: '192.168.1.8' });
        const agent = initAgent();

        await expect(agent.connect({}, { host: 'example.com', secureEndpoint: false }))
            .rejects
            .toThrow('Blocked request to private IP address: 192.168.1.8');
        expect(mockNetConnect).not.toHaveBeenCalled();
    });

    test('connects to resolved public IP to avoid hostname re-resolution', async () => {
        mockLookup.mockResolvedValue({ address: '93.184.216.34' });
        const agent = initAgent();

        await agent.connect({}, { host: 'example.com', secureEndpoint: false });

        expect(mockLookup).toHaveBeenCalledWith('example.com');
        expect(mockNetConnect).toHaveBeenCalledWith(expect.objectContaining({ host: '93.184.216.34' }));
    });

    test('handles unresolved hosts according to allowUnresolvedHosts setting', async () => {
        mockLookup.mockRejectedValue(new Error('lookup failed'));
        const blockedAgent = initAgent({ allowUnresolvedHosts: false });

        await expect(blockedAgent.connect({}, { host: 'missing-host.local', secureEndpoint: false }))
            .rejects
            .toThrow('Unable to resolve host: missing-host.local. Set privateAddressWhitelist.allowUnresolvedHosts to true to bypass this check.');
        expect(mockNetConnect).not.toHaveBeenCalled();

        const allowedAgent = initAgent({ allowUnresolvedHosts: true });
        await allowedAgent.connect({}, { host: 'missing-host.local', secureEndpoint: false });
        expect(mockNetConnect).toHaveBeenCalledWith(expect.objectContaining({ host: 'missing-host.local' }));
    });

    test('uses tls.connect for secure endpoints', async () => {
        mockLookup.mockResolvedValue({ address: '93.184.216.34' });
        const agent = initAgent();
        await agent.connect({}, { host: 'example.com', secureEndpoint: true });
        expect(mockLookup).toHaveBeenCalledWith('example.com');
        expect(mockTlsConnect).toHaveBeenCalledWith(expect.objectContaining({ host: '93.184.216.34' }));
        expect(mockNetConnect).not.toHaveBeenCalled();
    });
});

describe('private request filter URL check', () => {
    test('does nothing when the filter is off', async () => {
        initAgent({ enabled: false });

        expect(isPrivateRequestFilterEnabled()).toBe(false);
        await expect(checkPrivateRequestUrl('http://127.0.0.1/repo.git')).resolves.toBeUndefined();
        expect(mockLookup).not.toHaveBeenCalled();
    });

    test.each([
        'http://127.0.0.2/repo.git',
        'https://192.168.1.8/repo.git',
        'http://[::1]:8080/repo.git',
        'http://[::ffff:10.0.0.1]/repo.git',
        'http://0x7f.1/repo.git',
    ])('blocks the IP address URL %s', async (url) => {
        initAgent();

        expect(isPrivateRequestFilterEnabled()).toBe(true);
        await expect(checkPrivateRequestUrl(url)).rejects.toThrow('Blocked request to private IP address');
        expect(mockLookup).not.toHaveBeenCalled();
    });

    test('checks every address a host resolves to', async () => {
        initAgent();
        mockLookup.mockResolvedValue([{ address: '140.82.121.3', family: 4 }, { address: '10.1.2.3', family: 4 }]);

        await expect(checkPrivateRequestUrl('https://example.com/owner/repo')).rejects.toThrow('Blocked request to private IP address: 10.1.2.3 (example.com)');
        expect(mockLookup).toHaveBeenCalledWith('example.com', { all: true });
    });

    test('allows public and whitelisted addresses', async () => {
        initAgent({ privateAddressWhitelist: ['192.168.1.0/24'] });
        mockLookup.mockResolvedValue([{ address: '140.82.121.3', family: 4 }, { address: '192.168.1.8', family: 4 }]);

        await expect(checkPrivateRequestUrl('https://example.com/owner/repo')).resolves.toBeUndefined();
        await expect(checkPrivateRequestUrl('http://192.168.1.20/repo.git')).resolves.toBeUndefined();
        await expect(checkPrivateRequestUrl('http://192.168.2.20/repo.git')).rejects.toThrow('Blocked request to private IP address: 192.168.2.20');
    });

    test('handles unresolved hosts according to allowUnresolvedHosts setting', async () => {
        mockLookup.mockRejectedValue(new Error('lookup failed'));

        initAgent({ allowUnresolvedHosts: false });
        await expect(checkPrivateRequestUrl('https://missing-host.local/repo')).rejects.toThrow('Unable to resolve host: missing-host.local');

        initAgent({ allowUnresolvedHosts: true });
        await expect(checkPrivateRequestUrl('https://missing-host.local/repo')).resolves.toBeUndefined();
    });
});

describe('untrusted request agent', () => {
    test('returns undefined when the private request filter is enabled', () => {
        initAgent({ enabled: true });
        expect(getUntrustedRequestAgent()).toBeUndefined();
    });

    test('returns undefined when a request proxy owns outbound routing', () => {
        initAgent({ enabled: false, requestProxyEnabled: true });
        expect(getUntrustedRequestAgent()).toBeUndefined();
    });

    test('returns the same strict agent instance when the filter is disabled', () => {
        initAgent({ enabled: false });
        const agent = getUntrustedRequestAgent();
        expect(agent).toBeDefined();
        expect(getUntrustedRequestAgent()).toBe(agent);
    });

    test('blocks private addresses even when the configured whitelist allows them', async () => {
        initAgent({ enabled: false, privateAddressWhitelist: ['127.0.0.0/8', '::1/128'] });
        const agent = getUntrustedRequestAgent();

        await expect(agent.connect({}, { host: '127.0.0.1', secureEndpoint: false }))
            .rejects
            .toThrow('Blocked request to private IP address: 127.0.0.1');
        await expect(agent.connect({}, { host: '::1', secureEndpoint: false }))
            .rejects
            .toThrow('Blocked request to private IP address: ::1');
        expect(mockNetConnect).not.toHaveBeenCalled();
    });

    test('blocks hostnames that resolve to private addresses', async () => {
        initAgent({ enabled: false });
        mockLookup.mockResolvedValue({ address: '192.168.1.8' });
        const agent = getUntrustedRequestAgent();

        await expect(agent.connect({}, { host: 'internal.example.com', secureEndpoint: false }))
            .rejects
            .toThrow('Blocked request to private IP address: 192.168.1.8');
        expect(mockNetConnect).not.toHaveBeenCalled();
    });

    test('blocks unresolvable hostnames', async () => {
        initAgent({ enabled: false });
        mockLookup.mockRejectedValue(new Error('lookup failed'));
        const agent = getUntrustedRequestAgent();

        await expect(agent.connect({}, { host: 'missing-host.local', secureEndpoint: false }))
            .rejects
            .toThrow('Unable to resolve host: missing-host.local');
        expect(mockNetConnect).not.toHaveBeenCalled();
    });

    test('connects public hostnames to their resolved IP for both http and https', async () => {
        initAgent({ enabled: false });
        mockLookup.mockResolvedValue({ address: '93.184.216.34' });
        const agent = getUntrustedRequestAgent();

        await agent.connect({}, { host: 'example.com', secureEndpoint: false });
        expect(mockNetConnect).toHaveBeenCalledWith(expect.objectContaining({ host: '93.184.216.34' }));

        await agent.connect({}, { host: 'example.com', secureEndpoint: true });
        expect(mockTlsConnect).toHaveBeenCalledWith(expect.objectContaining({ host: '93.184.216.34' }));
    });
});

describe('agents for an address that the user entered', () => {
    beforeEach(() => initAgent({ enabled: false }));

    test('let only the entered server itself be private when it is on the internet', () => {
        const select = createAgentSelector('https://mcp.example.com/mcp');
        expect(select(new URL('https://mcp.example.com/other'))).toBeUndefined();
        expect(select(new URL('http://mcp.example.com/mcp'))).toBe(getUntrustedRequestAgent());
        expect(select(new URL('http://192.168.1.1/'))).toBe(getUntrustedRequestAgent());
    });

    test.each(['http://localhost:3000', 'http://nas/mcp', 'http://tools.home.arpa', 'http://192.168.1.8', 'http://[::1]:3000', 'http://[::ffff:10.0.0.1]'])('let %s lead to others in the private network', address => {
        expect(createAgentSelector(address)(new URL('http://192.168.1.1/'))).toBeUndefined();
    });

    test.each(['http://93.184.216.34', 'https://local.example.com', 'https://nas.example'])('do not let %s lead there', address => {
        expect(createAgentSelector(address)(new URL('http://192.168.1.1/'))).toBe(getUntrustedRequestAgent());
    });
});

describe('private request filter auto mode', () => {
    test.each([
        ['auto', { listen: false, userAccounts: false }, false, []],
        ['auto', { listen: true, userAccounts: false }, true, ['the server listens on the network']],
        ['auto', { listen: false, userAccounts: true }, true, ['user accounts are enabled']],
        [' Auto ', { listen: true, userAccounts: true }, true, ['the server listens on the network', 'user accounts are enabled']],
        [undefined, { listen: true, userAccounts: false }, true, ['the server listens on the network']],
        [undefined, { listen: false, userAccounts: false }, false, []],
    ])('resolves %p with %p', (value, context, enabled, autoReasons) => {
        expect(resolvePrivateRequestFilterState(value, context)).toEqual({ enabled, autoReasons });
    });

    test.each([
        [true, true],
        ['true', true],
        [false, false],
        ['false', false],
        [' FALSE ', false],
    ])('keeps explicit value %p regardless of listen and user accounts', (value, enabled) => {
        for (const context of [{ listen: false, userAccounts: false }, { listen: true, userAccounts: true }]) {
            expect(resolvePrivateRequestFilterState(value, context)).toEqual({ enabled, autoReasons: [] });
        }
    });

    test('installs the filter agent when auto mode is on, and loopback stays reachable', async () => {
        const result = initPrivateRequestFilter({
            listen: true,
            userAccounts: false,
            mode: 'auto',
            privateAddressWhitelist: ['127.0.0.0/8', '::1/128'],
            logBlocked: false,
            logAllowed: false,
            allowUnresolvedHosts: false,
            enableKeepAlive: false,
        });

        expect(result).toBe(true);
        expect(http.globalAgent).not.toBe(originalHttpGlobalAgent);
        expect(https.globalAgent).toBe(http.globalAgent);
        expect(getUntrustedRequestAgent()).toBeUndefined();

        const agent = http.globalAgent;
        await expect(agent.connect({}, { host: '127.0.0.1', secureEndpoint: false })).resolves.toEqual({ type: 'net-socket' });
        await expect(agent.connect({}, { host: '192.168.1.20', secureEndpoint: false }))
            .rejects
            .toThrow('privateAddressWhitelist.allowedRanges');
    });

    describe('in Docker', () => {
        const dockerRanges = ['192.168.65.254', '172.18.0.2/16'];
        const options = {
            listen: true,
            mode: 'auto',
            privateAddressWhitelist: ['127.0.0.0/8'],
            dockerRanges,
            logBlocked: false,
            logAllowed: false,
            allowUnresolvedHosts: false,
            enableKeepAlive: false,
        };

        test('allows the host and the container networks in auto mode, but no other private address', async () => {
            initPrivateRequestFilter(options);
            const agent = http.globalAgent;

            for (const host of ['127.0.0.1', '192.168.65.254', '172.18.0.9']) {
                await expect(agent.connect({}, { host, secureEndpoint: false })).resolves.toEqual({ type: 'net-socket' });
            }
            for (const host of ['192.168.65.1', '172.19.0.1', '192.168.1.20', '169.254.169.254']) {
                await expect(agent.connect({}, { host, secureEndpoint: false })).rejects.toThrow('Blocked request to private IP address');
            }
        });

        test('allows only the configured ranges when the filter is enabled explicitly', async () => {
            initPrivateRequestFilter({ ...options, mode: true });

            await expect(http.globalAgent.connect({}, { host: '192.168.65.254', secureEndpoint: false })).rejects.toThrow('Blocked request');
            expect(getUntrustedRequestAgent()).toBeUndefined();
        });

        test('allows only the configured ranges for untrusted URLs', async () => {
            initPrivateRequestFilter(options);
            const agent = getUntrustedRequestAgent();

            await expect(agent.connect({}, { host: '127.0.0.1', secureEndpoint: false })).resolves.toEqual({ type: 'net-socket' });
            await expect(agent.connect({}, { host: '192.168.65.254', secureEndpoint: false })).rejects.toThrow('Blocked request');
            await expect(agent.connect({}, { host: '172.18.0.9', secureEndpoint: false })).rejects.toThrow('Blocked request');
        });

        test('leaves untrusted URLs to the request proxy', () => {
            initPrivateRequestFilter({ ...options, requestProxyEnabled: true });
            expect(getUntrustedRequestAgent()).toBeUndefined();
        });
    });

    test('leaves the global agents alone when auto mode is off', () => {
        const result = initPrivateRequestFilter({
            listen: false,
            userAccounts: false,
            mode: 'auto',
            privateAddressWhitelist: ['127.0.0.0/8'],
            logBlocked: false,
            logAllowed: false,
            allowUnresolvedHosts: false,
            enableKeepAlive: false,
        });

        expect(result).toBe(false);
        expect(http.globalAgent).toBe(originalHttpGlobalAgent);
        expect(getUntrustedRequestAgent()).toBeDefined();
    });
});
