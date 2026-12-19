import ipaddr from 'ipaddr.js';
import ipMatching from 'ip-matching';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { getConfigValue } from './util.js';

const noopMiddleware = (_req, _res, next) => next();
/** @deprecated Do not use. A global middleware is provided at the application level. */
export const jsonParser = noopMiddleware;
/** @deprecated Do not use. A global middleware is provided at the application level. */
export const urlencodedParser = noopMiddleware;

/**
 * Gets the IP address of the client from the request object.
 * @param {import('express').Request} req Request object
 * @returns {string} IP address of the client
 */
export function getIpFromRequest(req) {
    let clientIp = req.socket.remoteAddress;
    if (!clientIp) {
        return 'unknown';
    }
    let ip = ipaddr.parse(clientIp);
    // Check if the IP address is IPv4-mapped IPv6 address
    if (ip.kind() === 'ipv6' && ip instanceof ipaddr.IPv6 && ip.isIPv4MappedAddress()) {
        const ipv4 = ip.toIPv4Address().toString();
        clientIp = ipv4;
    } else {
        clientIp = ip.toString();
    }
    return clientIp;
}

/**
 * Checks if an IP address matches any of the given patterns.
 * @param {string} ip IP address to check
 * @param {string[]} patterns IP addresses, wildcards or CIDR ranges
 * @returns {boolean} True if the address matches a pattern. False for anything that is not an IP address.
 */
export function ipMatchesAny(ip, patterns) {
    try {
        return patterns.some(pattern => ipMatching.matches(ip, ipMatching.getMatch(pattern)));
    } catch {
        return false;
    }
}

/**
 * @typedef {object} ForwardedIpOptions
 * @property {boolean} xRealIp Read the X-Real-IP header
 * @property {boolean} cfConnectingIp Read the CF-Connecting-IP header
 * @property {boolean} xForwardedFor Read the X-Forwarded-For header
 * @property {boolean} requireTrustedProxy Only read the headers of a request that a trusted proxy sent
 * @property {string[]} trustedProxies IP patterns of the trusted proxies. A single '*' trusts everyone.
 */

/**
 * Checks if an address is one of the trusted proxies.
 * @param {string} ip IP address to check
 * @param {string[]} trustedProxies IP patterns of the trusted proxies
 * @returns {boolean} True if the address is a trusted proxy
 */
function isTrustedProxy(ip, trustedProxies) {
    return trustedProxies.includes('*') || ipMatchesAny(ip, trustedProxies);
}

/**
 * Reads the client IP address from the forwarding headers of a request.
 * @param {import('node:http').IncomingHttpHeaders} headers Request headers
 * @param {string} peerIp Address the request was received from
 * @param {ForwardedIpOptions} options Which headers to read, and from whom
 * @returns {string|undefined} The client IP address, if a header names one
 */
export function readForwardedIp(headers, peerIp, options) {
    // Anyone can send these headers. They only mean something when a known proxy has written them.
    if (options.requireTrustedProxy && !isTrustedProxy(peerIp, options.trustedProxies)) {
        return undefined;
    }

    // Check if X-Real-IP is available
    if (headers['x-real-ip'] && options.xRealIp) {
        return headers['x-real-ip'].toString();
    }

    // Check for CF-Connecting-IP (Cloudflare) if available
    if (headers['cf-connecting-ip'] && options.cfConnectingIp) {
        return headers['cf-connecting-ip'].toString();
    }

    // Check for X-Forwarded-For and parse if available
    if (headers['x-forwarded-for'] && options.xForwardedFor) {
        const ipList = headers['x-forwarded-for'].toString().split(',').map(ip => ip.trim()).filter(Boolean);
        if (!options.requireTrustedProxy) {
            return ipList[0];
        }
        // Every proxy appends the address it received the request from, so the list is read from the end.
        // The client is the last address that is not a proxy of ours. Entries before it are whatever the client sent.
        return ipList.findLast(ip => !isTrustedProxy(ip, options.trustedProxies)) ?? ipList[0];
    }

    // If none of the headers are available, return undefined
    return undefined;
}

/**
 * Gets the forwarded header options from the config.
 * @param {Partial<ForwardedIpOptions>} [overrides] Values to use instead of the configured ones
 * @returns {ForwardedIpOptions} Options for reading the forwarding headers
 */
function getForwardedIpOptions(overrides = {}) {
    return {
        xRealIp: !!getConfigValue('forwardedHeaders.xRealIp', true, 'boolean'),
        cfConnectingIp: !!getConfigValue('forwardedHeaders.cfConnectingIp', false, 'boolean'),
        xForwardedFor: !!getConfigValue('forwardedHeaders.xForwardedFor', true, 'boolean'),
        requireTrustedProxy: !!getConfigValue('forwardedHeaders.requireTrustedProxy', true, 'boolean'),
        trustedProxies: getTrustedProxies(),
        ...overrides,
    };
}

/** @type {string[]|undefined} */
let trustedProxies;

/**
 * Gets the valid entries of the configured trusted proxies.
 * @returns {string[]} IP patterns of the trusted proxies
 */
function getTrustedProxies() {
    if (!trustedProxies) {
        const configured = getConfigValue('forwardedHeaders.trustedProxies', ['127.0.0.1', '::1']);
        const entries = Array.isArray(configured) ? configured : [];
        trustedProxies = entries.includes('*')
            ? ['*']
            : filterValidIpPatterns(entries, (entry, message) => `Warning: Ignoring invalid forwardedHeaders.trustedProxies entry ${entry} - ${message}`);
    }
    return trustedProxies;
}

/** Peers that were already told about, so the hint below is printed once for each. */
const ignoredHeaderPeers = new Set();
const MAX_IGNORED_HEADER_HINTS = 50;

/**
 * Prints a hint when forwarding headers were sent by someone who is not a trusted proxy.
 * @param {import('express').Request} req Express request object
 * @param {string} peerIp Address the request was received from
 * @param {ForwardedIpOptions} options Options the headers were read with
 */
function hintAtIgnoredHeaders(req, peerIp, options) {
    if (ignoredHeaderPeers.has(peerIp) || ignoredHeaderPeers.size >= MAX_IGNORED_HEADER_HINTS) {
        return;
    }
    if (readForwardedIp(req.headers, peerIp, { ...options, requireTrustedProxy: false }) === undefined) {
        return;
    }
    ignoredHeaderPeers.add(peerIp);
    console.warn(`Ignored the forwarded client address in a request from ${peerIp}, which is not a trusted proxy. If this is your reverse proxy, add it to forwardedHeaders.trustedProxies in config.yaml.`);
}

/**
 * Get the client IP address from the request headers.
 * With `forwardedHeaders.requireTrustedProxy` enabled, the headers are only read if a trusted proxy sent the request.
 * @param {import('express').Request} req Express request object
 * @returns {string|undefined} The client IP address
 */
export function getRealOrForwardedIp(req) {
    const peerIp = getIpFromRequest(req);
    const options = getForwardedIpOptions();
    const forwardedIp = readForwardedIp(req.headers, peerIp, options);
    if (forwardedIp === undefined && options.requireTrustedProxy) {
        hintAtIgnoredHeaders(req, peerIp, options);
    }
    return forwardedIp;
}

/**
 * Get the address the request headers name as the client, no matter who sent the request.
 * This is a claim, not a fact. Only use it to reject a request, never to allow something.
 * @param {import('express').Request} req Express request object
 * @returns {string|undefined} The claimed client IP address
 */
export function getClaimedForwardedIp(req) {
    return getRealOrForwardedIp(req) ?? readForwardedIp(req.headers, getIpFromRequest(req), getForwardedIpOptions({ requireTrustedProxy: false }));
}

/**
 * Gets the IP address of the client, optionally including the real/forwarded IP from headers.
 * Most common use cases: key for rate limiter, logging, etc. where you want to have the real client IP if behind a reverse proxy.
 * @param {import('express').Request} request Request object
 * @param {boolean} includeHeaderIp Whether to include the real/forwarded IP from headers
 * @returns {string} IP address of the client (will include "forwarded" info if includeHeaderIp is true and headers are present)
 */
export function getIpAddress(request, includeHeaderIp) {
    const socketIp = getIpFromRequest(request);
    const forwardedIp = includeHeaderIp && getRealOrForwardedIp(request);
    return forwardedIp ? `${socketIp} (forwarded: ${forwardedIp})` : socketIp;
}

/**
 * Checks if the request is coming from a Firefox browser.
 * @param {import('express').Request} req Request object
 * @returns {boolean} True if the request is from Firefox, false otherwise.
 */
export function isFirefox(req) {
    const userAgent = req.headers['user-agent'] || '';
    return /firefox/i.test(userAgent);
}

/**
 * Filters and validates IP patterns.
 * @param {string[]} entries - The list of IP patterns to validate
 * @param {(entry: string, message: string) => string} formatLog - The function to format the warning message for invalid entries
 * @returns {string[]} The list of valid IP patterns
 */
export function filterValidIpPatterns(entries, formatLog) {
    const validEntries = [];

    if (!Array.isArray(entries)) {
        return validEntries;
    }

    for (const entry of entries) {
        try {
            // This will throw if the entry is not a valid IP or CIDR
            ipMatching.getMatch(entry);
            validEntries.push(entry);
        } catch (e) {
            if (typeof formatLog === 'function') {
                console.warn(formatLog(entry, e?.message || 'Unknown error'));
            }
        }
    }

    return validEntries;
}

/**
 * Sets the Retry-After header on the response based on the rate limit information.
 * @param {import('express').Response} response Express response object
 * @param {RateLimiterRes} rateLimit The rate limit information from rate-limiter-flexible
 * @returns {import('express').Response} The response object with the Retry-After header set if applicable
 */
export function retryAfter(response, rateLimit) {
    if (response.headersSent || !(rateLimit instanceof RateLimiterRes)) {
        return response;
    }
    const retryAfter = Math.ceil(rateLimit.msBeforeNext / 1000);
    response.set('Retry-After', retryAfter.toString());
    return response;
}
