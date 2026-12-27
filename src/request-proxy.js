import process from 'node:process';
import http from 'node:http';
import https from 'node:https';
import { parse } from 'node:url';
import { ProxyAgent } from 'proxy-agent';
import { getProxyForUrl as envGetProxyForUrl } from 'proxy-from-env';
import { isValidUrl, color } from './util.js';

const LOG_HEADER = '[Request Proxy]';

const DEFAULT_PORTS = { http: 80, https: 443, ws: 80, wss: 443 };

function ipToNumber(ip) {
    return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

function isIpv4(host) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

function cidrContains(ip, cidr) {
    const slash = cidr.indexOf('/');
    if (slash === -1) return false;
    const network = cidr.slice(0, slash);
    const prefix = Number(cidr.slice(slash + 1));
    if (!isIpv4(network) || !Number.isFinite(prefix) || prefix < 0 || prefix > 32) return false;
    const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
    return (ipToNumber(ip) & mask) === (ipToNumber(network) & mask);
}

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchBypassEntry(hostname, port, entry) {
    let target = entry;
    let entryPort = 0;
    const lastColon = target.lastIndexOf(':');
    if (lastColon !== -1 && !target.includes('/')) {
        const after = target.slice(lastColon + 1);
        if (/^\d+$/.test(after)) {
            target = target.slice(0, lastColon);
            entryPort = Number(after);
        }
    }
    if (entryPort && entryPort !== port) return false;
    if (target.includes('/')) return cidrContains(isIpv4(hostname) ? ipToNumber(hostname) : 0, target);
    if (target.startsWith('*.')) {
        const suffix = target.slice(2);
        return hostname === suffix || hostname.endsWith('.' + suffix);
    }
    if (target.includes('*')) {
        return new RegExp(`^${escapeRegExp(target).replace(/\*/g, '.*')}$`).test(hostname);
    }
    return hostname === target;
}

function shouldBypass(hostname, port, bypass) {
    return bypass.some((entry) => matchBypassEntry(hostname, port, entry));
}

function makeGetProxyForUrl(bypass) {
    return function getProxyForUrl(url) {
        const parsed = typeof url === 'string' ? parse(url) : url;
        const proto = (parsed.protocol || '').split(':')[0];
        let hostname = parsed.hostname || parsed.host;
        if (!hostname) return '';
        hostname = hostname.replace(/:\d*$/, '');
        const port = Number(parsed.port) || DEFAULT_PORTS[proto] || 0;
        if (shouldBypass(hostname, port, bypass)) return '';
        return envGetProxyForUrl(url);
    };
}

/**
 * Initialize request proxy.
 * @param {ProxySettings} settings Proxy settings.
 * @typedef {object} ProxySettings
 * @property {boolean} enabled Whether proxy is enabled.
 * @property {string} url Proxy URL.
 * @property {string[]} bypass List of URLs to bypass proxy.
 * @property {boolean} enableKeepAlive Enable HTTP/HTTPS keep-alive.
 * @property {boolean} privateRequestFilterEnabled Whether the private request filter is enabled.
 */
export default function initRequestProxy({ enabled, url, bypass, enableKeepAlive, privateRequestFilterEnabled }) {
    try {
        // No proxy is enabled, so return
        if (!enabled) {
            return;
        }

        if (privateRequestFilterEnabled) {
            console.warn(color.yellow(LOG_HEADER), 'Warning: Request proxy is enabled while private request filter is also enabled. Only URLs that BYPASS the request proxy will be checked.');
            console.warn(color.yellow(LOG_HEADER), 'To ensure all requests are properly filtered, disable the request proxy.');
        }

        if (!url) {
            console.error(color.red(LOG_HEADER), 'No proxy URL provided');
            return;
        }

        if (!isValidUrl(url)) {
            console.error(color.red(LOG_HEADER), 'Invalid proxy URL provided');
            return;
        }

        // ProxyAgent uses proxy-from-env under the hood
        // Reference: https://github.com/Rob--W/proxy-from-env
        process.env.all_proxy = url;

        const httpAgent = http.globalAgent;
        const httpsAgent = https.globalAgent;

        const proxyOpts = { httpAgent, httpsAgent, keepAlive: enableKeepAlive };
        if (Array.isArray(bypass) && bypass.length > 0) {
            proxyOpts.getProxyForUrl = makeGetProxyForUrl(bypass);
        }

        const proxyAgent = new ProxyAgent(proxyOpts);

        http.globalAgent = proxyAgent;
        https.globalAgent = proxyAgent;

        console.info();
        console.info(color.green(LOG_HEADER), 'Proxy URL is used:', color.blue(url));
        console.info();
    } catch (error) {
        console.error(color.red(LOG_HEADER), 'Failed to initialize request proxy:', error);
    }
}
