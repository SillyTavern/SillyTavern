import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../src/util.js', () => ({
    getConfigValue: (_key, defaultValue = null) => defaultValue,
}));

const { readForwardedIp, ipMatchesAny } = await import('../src/express-common.js');

const options = {
    xRealIp: true,
    cfConnectingIp: true,
    xForwardedFor: true,
    requireTrustedProxy: true,
    trustedProxies: ['127.0.0.1', '::1', '10.0.0.0/24'],
};
const PROXY = '127.0.0.1';
const STRANGER = '203.0.113.7';

describe('readForwardedIp', () => {
    test('reads the headers of a trusted proxy', () => {
        expect(readForwardedIp({ 'x-real-ip': '198.51.100.1' }, PROXY, options)).toBe('198.51.100.1');
        expect(readForwardedIp({ 'cf-connecting-ip': '198.51.100.2' }, PROXY, options)).toBe('198.51.100.2');
        expect(readForwardedIp({ 'x-forwarded-for': '198.51.100.3' }, PROXY, options)).toBe('198.51.100.3');
        expect(readForwardedIp({ 'x-forwarded-for': '198.51.100.3' }, '10.0.0.5', options)).toBe('198.51.100.3');
    });

    test('does not read headers from anyone else', () => {
        expect(readForwardedIp({ 'x-real-ip': '198.51.100.1' }, STRANGER, options)).toBeUndefined();
        expect(readForwardedIp({ 'x-forwarded-for': '198.51.100.3' }, STRANGER, options)).toBeUndefined();
        expect(readForwardedIp({ 'x-real-ip': '198.51.100.1' }, 'unknown', options)).toBeUndefined();
    });

    test('takes the last address of X-Forwarded-For that is not a trusted proxy', () => {
        // The proxy appended the address it saw; what came before it was sent by the client
        expect(readForwardedIp({ 'x-forwarded-for': '192.0.2.1, 198.51.100.3' }, PROXY, options)).toBe('198.51.100.3');
        // Two of our own proxies in a row
        expect(readForwardedIp({ 'x-forwarded-for': '198.51.100.3, 10.0.0.9' }, PROXY, options)).toBe('198.51.100.3');
        expect(readForwardedIp({ 'x-forwarded-for': '10.0.0.8, 10.0.0.9' }, PROXY, options)).toBe('10.0.0.8');
    });

    test('respects the disabled headers', () => {
        const onlyForwardedFor = { ...options, xRealIp: false, cfConnectingIp: false };
        expect(readForwardedIp({ 'x-real-ip': '198.51.100.1', 'x-forwarded-for': '198.51.100.3' }, PROXY, onlyForwardedFor)).toBe('198.51.100.3');
        expect(readForwardedIp({ 'x-real-ip': '198.51.100.1' }, PROXY, onlyForwardedFor)).toBeUndefined();
    });

    test('a wildcard trusts every sender', () => {
        expect(readForwardedIp({ 'x-real-ip': '198.51.100.1' }, STRANGER, { ...options, trustedProxies: ['*'] })).toBe('198.51.100.1');
    });

    test('without the requirement the headers are read as before', () => {
        const legacy = { ...options, requireTrustedProxy: false };
        expect(readForwardedIp({ 'x-real-ip': '198.51.100.1' }, STRANGER, legacy)).toBe('198.51.100.1');
        expect(readForwardedIp({ 'x-forwarded-for': '192.0.2.1, 198.51.100.3' }, STRANGER, legacy)).toBe('192.0.2.1');
    });
});

describe('ipMatchesAny', () => {
    test('matches addresses, ranges and nothing else', () => {
        expect(ipMatchesAny('10.0.0.5', ['10.0.0.0/24'])).toBe(true);
        expect(ipMatchesAny('10.0.1.5', ['10.0.0.0/24'])).toBe(false);
        expect(ipMatchesAny('not an address', ['10.0.0.0/24'])).toBe(false);
    });
});
