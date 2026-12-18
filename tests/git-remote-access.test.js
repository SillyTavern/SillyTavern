/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { describe, test, expect, jest, beforeAll, beforeEach } from '@jest/globals';

const mockFetch = jest.fn();
const mockCheckPrivateRequestUrl = jest.fn();
let filterEnabled = true;

jest.unstable_mockModule('node-fetch', () => ({
    default: mockFetch,
}));

jest.unstable_mockModule('../src/private-request-filter.js', () => ({
    isPrivateRequestFilterEnabled: () => filterEnabled,
    checkPrivateRequestUrl: mockCheckPrivateRequestUrl,
}));

/** @type {import('../src/git/remote-access.js')} */
let remoteAccess;

beforeAll(async () => {
    remoteAccess = await import('../src/git/remote-access.js');
});

beforeEach(() => {
    filterEnabled = true;
    mockFetch.mockReset();
    mockCheckPrivateRequestUrl.mockReset();
    mockCheckPrivateRequestUrl.mockResolvedValue(undefined);
    // No redirect by default
    mockFetch.mockImplementation(async (url) => ({ url: String(url), redirected: false, body: null }));
});

/**
 * @param {string} finalUrl URL the probe request ends up at
 */
function mockRedirectTo(finalUrl) {
    mockFetch.mockImplementation(async () => ({ url: finalUrl, redirected: true, body: null }));
}

describe('git remote access', () => {
    test('leaves remotes and git config alone when the filter is off', async () => {
        filterEnabled = false;

        expect(remoteAccess.getGitRemoteConfig()).toEqual([]);
        await expect(remoteAccess.prepareGitRemoteUrl('ssh://git@example.com/owner/repo.git')).resolves.toBe('ssh://git@example.com/owner/repo.git');
        expect(mockCheckPrivateRequestUrl).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    test('turns off redirects in git while the filter is on', () => {
        expect(remoteAccess.getGitRemoteConfig()).toEqual(['http.followRedirects=false']);
    });

    test.each([
        'ssh://git@example.com/owner/repo.git',
        'git://example.com/owner/repo.git',
        'file:///srv/repo.git',
        'git@example.com:owner/repo.git',
        'ext::sh -c touch% /tmp/x',
    ])('refuses the remote %s', async (url) => {
        await expect(remoteAccess.prepareGitRemoteUrl(url)).rejects.toBeInstanceOf(remoteAccess.GitRemoteNotAllowedError);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    test('refuses a remote the filter blocks, without contacting it', async () => {
        mockCheckPrivateRequestUrl.mockRejectedValue(new Error('Blocked request to private IP address: 127.0.0.2'));

        const result = remoteAccess.prepareGitRemoteUrl('http://127.0.0.2/repo.git');
        await expect(result).rejects.toBeInstanceOf(remoteAccess.GitRemoteNotAllowedError);
        await expect(result).rejects.toMatchObject({ reason: 'Blocked request to private IP address: 127.0.0.2' });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    test('keeps an allowed remote that does not redirect', async () => {
        await expect(remoteAccess.prepareGitRemoteUrl('https://github.com/owner/repo')).resolves.toBe('https://github.com/owner/repo');
        expect(String(mockFetch.mock.calls[0][0])).toBe('https://github.com/owner/repo/info/refs?service=git-upload-pack');
    });

    test('uses the URL a remote redirects to after checking it', async () => {
        mockRedirectTo('https://gitlab.com/owner/repo.git/info/refs?service=git-upload-pack');

        await expect(remoteAccess.prepareGitRemoteUrl('https://gitlab.com/owner/repo')).resolves.toBe('https://gitlab.com/owner/repo.git');
        expect(mockCheckPrivateRequestUrl).toHaveBeenCalledTimes(2);
        expect(String(mockCheckPrivateRequestUrl.mock.calls[1][0])).toBe('https://gitlab.com/owner/repo.git');
    });

    test('refuses a redirect to a blocked address', async () => {
        mockRedirectTo('http://internal.example/repo.git/info/refs?service=git-upload-pack');
        mockCheckPrivateRequestUrl
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('Blocked request to private IP address: 10.0.0.5'));

        await expect(remoteAccess.prepareGitRemoteUrl('https://example.com/owner/repo')).rejects.toBeInstanceOf(remoteAccess.GitRemoteNotAllowedError);
    });

    test('keeps credentials only for a redirect on the same host', async () => {
        mockRedirectTo('https://example.com/owner/renamed/info/refs?service=git-upload-pack');
        await expect(remoteAccess.prepareGitRemoteUrl('https://user:token@example.com/owner/repo')).resolves.toBe('https://user:token@example.com/owner/renamed');
        expect(String(mockFetch.mock.calls[0][0])).not.toContain('token');

        mockRedirectTo('https://other.example/owner/repo/info/refs?service=git-upload-pack');
        await expect(remoteAccess.prepareGitRemoteUrl('https://user:token@example.com/owner/repo')).resolves.toBe('https://other.example/owner/repo');
    });

    test('keeps the remote when the redirect probe fails, since git does not follow redirects', async () => {
        mockFetch.mockRejectedValue(new Error('request failed'));

        await expect(remoteAccess.prepareGitRemoteUrl('https://example.com/owner/repo')).resolves.toBe('https://example.com/owner/repo');
    });
});
