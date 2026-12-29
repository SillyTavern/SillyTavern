import fetch from 'node-fetch';

import { checkPrivateRequestUrl, isPrivateRequestFilterEnabled } from '../private-request-filter.js';

/**
 * Transports git may use for a remote while the private request filter is enabled.
 * Others (ssh, git, file, scp-like addresses) make connections that cannot be checked against the filter.
 */
const FILTERED_PROTOCOLS = Object.freeze(['http:', 'https:']);

/**
 * A git remote that is refused by the private request filter.
 * The message can be shown to the user; the details are logged on the server.
 */
export class GitRemoteNotAllowedError extends Error {
    /**
     * @param {string} reason Why the remote is refused
     */
    constructor(reason) {
        super('The git remote is not allowed by the private request filter. Check the server logs for more details.');
        this.name = 'GitRemoteNotAllowedError';
        this.reason = reason;
    }
}

/**
 * Checks a URL against the private request filter, raising a {@link GitRemoteNotAllowedError} when it is refused.
 * @param {URL} url URL to check
 * @returns {Promise<void>}
 */
async function checkRemoteUrl(url) {
    if (!FILTERED_PROTOCOLS.includes(url.protocol)) {
        throw new GitRemoteNotAllowedError(`Only HTTP and HTTPS git remotes can be used while the private request filter is enabled, got ${url.protocol}`);
    }
    try {
        await checkPrivateRequestUrl(url);
    } catch (error) {
        throw new GitRemoteNotAllowedError(error instanceof Error ? error.message : String(error));
    }
}

const INFO_REFS_PATH = '/info/refs';
const PREFLIGHT_TIMEOUT_MS = 30 * 1000;

/**
 * Gets the git configuration to use for commands that talk to a remote.
 * While the private request filter is enabled, the system git binary must not follow redirects itself:
 * its requests do not go through the filter, so a redirect target would be unchecked.
 * Redirected remotes are resolved beforehand by {@link prepareGitRemoteUrl} instead.
 * @returns {string[]} Values for git's -c option
 */
export function getGitRemoteConfig() {
    return isPrivateRequestFilterEnabled() ? ['http.followRedirects=false'] : [];
}

/**
 * Finds where a repository URL redirects to, using Node's agents so that every hop goes through
 * the private request filter. This keeps renamed repositories and URLs without ".git" working
 * while git itself does not follow redirects.
 * @param {URL} url Repository URL
 * @returns {Promise<URL|null>} The redirected repository URL, or null if there is none or it could not be determined
 */
async function findRedirectedRepositoryUrl(url) {
    const probeUrl = new URL(url);
    probeUrl.username = '';
    probeUrl.password = '';
    probeUrl.hash = '';
    probeUrl.pathname = probeUrl.pathname.replace(/\/+$/, '') + INFO_REFS_PATH;
    probeUrl.search = '?service=git-upload-pack';

    const response = await fetch(probeUrl, {
        headers: { 'User-Agent': 'git/2 (SillyTavern)' },
        signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS),
    });
    response.body?.destroy();

    const finalUrl = new URL(response.url);
    if (!response.redirected || !finalUrl.pathname.endsWith(INFO_REFS_PATH)) {
        return null;
    }

    finalUrl.pathname = finalUrl.pathname.slice(0, -INFO_REFS_PATH.length);
    finalUrl.search = '';
    if (finalUrl.host === url.host) {
        finalUrl.username = url.username;
        finalUrl.password = url.password;
    }
    return finalUrl;
}

/**
 * Prepares a remote URL for a git command. While the private request filter is enabled, the URL must use
 * HTTP or HTTPS and its host must not resolve to a blocked private address; a redirect is resolved and
 * checked the same way, and the URL it leads to is returned. Without the filter the URL is returned as is.
 * @param {string} remoteUrl Remote URL
 * @returns {Promise<string>} URL to give to git
 * @throws {GitRemoteNotAllowedError} When the filter does not allow the remote
 */
export async function prepareGitRemoteUrl(remoteUrl) {
    if (!isPrivateRequestFilterEnabled()) {
        return remoteUrl;
    }

    let url;
    try {
        url = new URL(remoteUrl);
    } catch {
        // Like the scp-like "git@host:owner/repo.git" form, which uses SSH
        throw new GitRemoteNotAllowedError('Only HTTP and HTTPS git remotes can be used while the private request filter is enabled');
    }
    await checkRemoteUrl(url);

    let redirectedUrl = null;
    try {
        redirectedUrl = await findRedirectedRepositoryUrl(url);
    } catch {
        // Not reachable, or a redirect hop was blocked by the filter (which logs it):
        // git tries the URL itself, without following redirects
    }

    if (!redirectedUrl || redirectedUrl.href === url.href) {
        return remoteUrl;
    }

    await checkRemoteUrl(redirectedUrl);
    return redirectedUrl.href;
}
