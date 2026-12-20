import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import ipMatch from 'ip-matching';
import ipRegex from 'ip-regex';
import ipaddr from 'ipaddr.js';
import { Agent } from 'agent-base';
import { color } from './util.js';
import { filterValidIpPatterns } from './express-common.js';

const LOG_HEADER = '[Private Request Filter]';

/** @type {import('ip-matching').IPMatch[]} */
const privateIpRanges = [
    // "This host on this network", reaches the local machine on most systems (IPv4)
    ipMatch.getMatch('0.0.0.0/8'),
    // Loopback (IPv4)
    ipMatch.getMatch('127.0.0.0/8'),
    // Class A private network
    ipMatch.getMatch('10.0.0.0/8'),
    // Class B private network
    ipMatch.getMatch('172.16.0.0/12'),
    // Class C private network
    ipMatch.getMatch('192.168.0.0/16'),
    // Link-local address (IPv4)
    ipMatch.getMatch('169.254.0.0/16'),
    // Shared address space, used by carrier-grade NAT and overlay networks
    ipMatch.getMatch('100.64.0.0/10'),
    // Unspecified address, reaches the local machine on most systems (IPv6)
    ipMatch.getMatch('::/128'),
    // Loopback (IPv6)
    ipMatch.getMatch('::1/128'),
    // Unique local address (IPv6)
    ipMatch.getMatch('fc00::/7'),
    // Link-local address (IPv6)
    ipMatch.getMatch('fe80::/10'),
];

/** Names that only exist in a private network. Nobody on the internet can decide where they lead. */
const PRIVATE_NAME = /^[^.]+$|\.(localhost|local|lan|home|internal|home\.arpa)$/i;

/**
 * Check if the given address is a private IP address.
 * @param {string} address The IP address to check.
 * @returns {boolean} Whether the given address is a private IP address.
 */
const isPrivateIp = address => privateIpRanges.some(range => range.matches(address));

/**
 * Gets the address that a connection to the given IP address ends up at.
 * An IPv6 address can carry an IPv4 address (IPv4-mapped addresses, NAT64), which is then the one to check.
 * @param {string} address The IP address to connect to.
 * @returns {string} The carried IPv4 address, or the address itself.
 */
function getEffectiveAddress(address) {
    try {
        const parsed = ipaddr.parse(address);
        if (parsed instanceof ipaddr.IPv6) {
            if (parsed.isIPv4MappedAddress()) {
                return parsed.toIPv4Address().toString();
            }
            // NAT64 well-known prefix, the IPv4 address is in the last 32 bits
            if (parsed.range() === 'rfc6052') {
                const [high, low] = parsed.parts.slice(6);
                return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
            }
        }
    } catch {
        // Not parseable, check it as it is
    }
    return address;
}

/**
 * Custom HTTP/HTTPS agent that blocks requests to private IP addresses unless they are explicitly allowed in the private address whitelist.
 * This is used to prevent Server-Side Request Forgery (SSRF) attacks by ensuring that the server cannot make requests to internal services or resources that are not intended to be exposed.
 * The agent checks if the target host resolves to a private IP address and blocks the request if it does, unless the IP address is included in the private address whitelist.
 * The private address whitelist can contain specific IP addresses or CIDR ranges that are allowed to be accessed even if they fall within private IP ranges.
 */
class PrivateRequestAgent extends Agent {
    /**
     * List of private IP addresses or CIDR ranges to allow
     * @type {Readonly<import('ip-matching').IPMatch[]>}
     */
    privateAddressWhitelist = [];

    /**
     * Whether to log blocked requests to the console
     * @type {boolean}
     */
    logBlocked = true;

    /**
     * Whether to log allowed requests to the console
     * @type {boolean}
     */
    logAllowed = false;

    /**
     * Whether to allow requests to hosts that cannot be resolved
     * @type {boolean}
     */
    allowUnresolvedHosts = false;

    /**
     * Create a new PrivateRequestAgent instance.
     * @param {object} options
     * @param {string[]} options.privateAddressWhitelist List of private IP addresses or CIDR ranges to allow.
     * @param {boolean} options.logBlocked Whether to log blocked requests to the console.
     * @param {boolean} options.logAllowed Whether to log allowed requests to the console.
     * @param {boolean} options.allowUnresolvedHosts Whether to allow requests to hosts that cannot be resolved.
     * @param {boolean} options.enableKeepAlive Whether to enable HTTP/HTTPS keep-alive.
     */
    constructor(options = { privateAddressWhitelist: [], logBlocked: true, logAllowed: false, allowUnresolvedHosts: false, enableKeepAlive: false }) {
        super({ keepAlive: options.enableKeepAlive });

        const logEntryWarning = (entry, message) => `${color.red('Warning')}: Ignoring invalid private whitelist entry ${color.yellow(entry)} - ${message}`;
        const whitelistArray = Array.isArray(options.privateAddressWhitelist) ? options.privateAddressWhitelist : [];
        this.privateAddressWhitelist = Object.freeze(filterValidIpPatterns(whitelistArray, logEntryWarning).map(pattern => ipMatch.getMatch(pattern)));
        this.allowUnresolvedHosts = options.allowUnresolvedHosts;
        this.logBlocked = options.logBlocked;
        this.logAllowed = options.logAllowed;
    }

    /**
     * Check whether a connection to the given IP address is allowed: it is not private, or it is whitelisted.
     * @param {string} address The IP address to check.
     * @returns {boolean} Whether a connection to the address is allowed.
     */
    isAddressAllowed(address) {
        // The checks look at where the connection ends up, the connection itself uses the address as given
        const effectiveAddress = getEffectiveAddress(address);
        return !isPrivateIp(effectiveAddress)
            || this.#isAllowedPrivateAddress(effectiveAddress)
            || this.#isAllowedPrivateAddress(address);
    }

    /**
     * Check if the given address is allowed based on the private address whitelist.
     * @param {string} address The IP address to check.
     * @returns {boolean} Whether the given address is allowed based on the private address whitelist.
     */
    #isAllowedPrivateAddress(address) {
        // Permit the request if the private IP address is in the whitelist
        return this.privateAddressWhitelist.some(match => match.matches(address));
    }

    /**
     * Connect method that checks if the target host resolves to a private IP address and blocks the request if it does.
     * @param {http.ClientRequest} _req HTTP request object.
     * @param {import('agent-base').AgentConnectOpts} options Agent connection options.
     */
    async connect(_req, options) {
        /**
         * Raise an error and log it if necessary.
         * @param {string} message The error message.
         * @param {boolean} [log=true] Whether to log the error to the console.
         */
        const raiseError = (message, log = true) => {
            if (log) {
                console.error(color.red(LOG_HEADER), message);
            }
            throw new Error(message);
        };

        /**
         * Establish a connection to the target host using either TLS or a regular socket based on the options provided.
         * @param {string|null} [hostOverride] Pass a host to override the one in options when connecting.
         * @returns {net.Socket|tls.TLSSocket} A socket connected to the target host.
         */
        const connect = (hostOverride = null) => {
            if (hostOverride) {
                options.host = hostOverride;
            }
            if (options.secureEndpoint) {
                return tls.connect(options);
            } else {
                return net.connect(options);
            }
        };

        /**
         * Validate the given IP address against the private address whitelist and connect if it's allowed.
         * @param {string} ip The IP address to validate.
         * @returns {net.Socket|tls.TLSSocket} A socket connected to the target IP address if it's allowed, otherwise an error is raised.
         */
        const validateIpAddress = (ip) => {
            // Not a private IP address, allow the request
            if (!isPrivateIp(getEffectiveAddress(ip))) {
                return connect(ip);
            }

            // Private IP address, check if it's allowed in the whitelist
            if (this.isAddressAllowed(ip)) {
                if (this.logAllowed) {
                    console.info(color.green(LOG_HEADER), 'Allowed request to private IP address:', color.blue(ip));
                }

                return connect(ip);
            }

            return raiseError(`Blocked request to private IP address: ${ip}. To allow it, add the address or its range to privateAddressWhitelist.allowedRanges in config.yaml.`, this.logBlocked);
        };

        /**
         * Resolve the given host to an IP address using DNS lookup.
         * @param {string} host The host to resolve to an IP address.
         * @returns {Promise<string>} The resolved IP address for the given host, or an empty string if the host cannot be resolved.
         */
        const lookupHost = async (host) => {
            try {
                return (await dns.promises.lookup(host)).address;
            } catch {
                return '';
            }
        };

        const host = options.host;

        if (!host) {
            return raiseError('No host specified in request options', true);
        }

        const isIp = ipRegex.v4({ exact: true }).test(host) || ipRegex.v6({ exact: true }).test(host);

        if (isIp) {
            return validateIpAddress(host);
        } else {
            const address = await lookupHost(host);
            if (!address) {
                if (this.allowUnresolvedHosts) {
                    return connect();
                } else {
                    return raiseError(`Unable to resolve host: ${host}. Set privateAddressWhitelist.allowUnresolvedHosts to true to bypass this check.`, true);
                }
            }

            return validateIpAddress(address);
        }
    }
}

/**
 * Whether requests to untrusted URLs should follow the global agent chain instead of the strict agent:
 * either the private request filter is enabled (the global agents filter with the user's configured
 * whitelist), or a request proxy owns outbound routing and a direct connection would bypass it.
 * @type {boolean}
 */
let untrustedFilteringDelegated = false;

/** @type {PrivateRequestAgent|null} */
let strictAgent = null;

/**
 * The agent for untrusted URLs while the filter also allows the Docker host and networks: it allows only the
 * configured whitelist. Null when the global agent does not allow more than that.
 * @type {PrivateRequestAgent|null}
 */
let configuredOnlyAgent = null;

/**
 * The agent of the enabled private request filter, null when the filter is off.
 * @type {PrivateRequestAgent|null}
 */
let filterAgent = null;

/**
 * Whether the private request filter is enabled.
 * @returns {boolean}
 */
export function isPrivateRequestFilterEnabled() {
    return filterAgent !== null;
}

/**
 * Checks a URL against the private request filter before it is requested by something that does not go
 * through Node's agents, like the system git binary. Unlike the agent, which connects to the first address
 * of a host, every address the host resolves to is checked, since such a client may connect to any of them.
 * Does nothing when the filter is off.
 * @param {string|URL} url URL to check
 * @returns {Promise<void>} Resolves when the URL is allowed
 * @throws {Error} When the host resolves to a blocked private address or cannot be resolved
 */
export async function checkPrivateRequestUrl(url) {
    const agent = filterAgent;
    if (!agent) {
        return;
    }

    const host = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
    if (!host) {
        throw new Error('No host specified in the URL');
    }

    const isIp = ipRegex.v4({ exact: true }).test(host) || ipRegex.v6({ exact: true }).test(host);
    let addresses = [host];
    if (!isIp) {
        try {
            addresses = (await dns.promises.lookup(host, { all: true })).map(entry => entry.address);
        } catch {
            addresses = [];
        }
        if (addresses.length === 0) {
            if (agent.allowUnresolvedHosts) {
                return;
            }
            throw new Error(`Unable to resolve host: ${host}. Set privateAddressWhitelist.allowUnresolvedHosts to true to bypass this check.`);
        }
    }

    const blocked = addresses.find(address => !agent.isAddressAllowed(address));
    if (blocked) {
        const message = `Blocked request to private IP address: ${blocked} (${host}). To allow it, add the address or its range to privateAddressWhitelist.allowedRanges in config.yaml.`;
        if (agent.logBlocked) {
            console.error(color.red(LOG_HEADER), message);
        }
        throw new Error(message);
    }
}

/**
 * Get the agent to use for outbound requests to untrusted, user-supplied URLs (e.g. /api/search/visit).
 * Returns a strict agent that blocks all private addresses at connection time, including on redirect hops,
 * regardless of whether the private request filter is enabled. Returns undefined when the global agent
 * chain already handles these requests (private request filter enabled, or request proxy owns routing),
 * so the default agent selection applies. The addresses that are allowed automatically in Docker are meant
 * for the user's own backends and do not apply to untrusted URLs.
 * @returns {PrivateRequestAgent|undefined} The agent to pass to the outbound request, or undefined.
 */
export function getUntrustedRequestAgent() {
    if (configuredOnlyAgent) {
        return configuredOnlyAgent;
    }
    if (untrustedFilteringDelegated) {
        return undefined;
    }
    if (!strictAgent) {
        strictAgent = new PrivateRequestAgent({ privateAddressWhitelist: [], logBlocked: true, logAllowed: false, allowUnresolvedHosts: false, enableKeepAlive: false });
    }
    return strictAgent;
}

/**
 * Get how to pick the agents for requests that start at an address the user entered, which may well be private.
 * Where a server on the internet redirects to, or what else it names, is not the choice of the user. It must not
 * lead into the private network. A server in the private network may name others there, like its login server.
 * @param {string|URL} address Address that the user entered.
 * @returns {(url: URL) => PrivateRequestAgent|undefined} Gets the agent for an address. node-fetch also calls it for every redirect.
 */
export function createAgentSelector(address) {
    const { origin, hostname } = new URL(address);
    const host = hostname.replace(/^\[(.*)\]$/, '$1');
    const isPrivate = net.isIP(host) ? isPrivateIp(getEffectiveAddress(host)) : PRIVATE_NAME.test(host);
    return url => isPrivate || url.origin === origin ? undefined : getUntrustedRequestAgent();
}

/**
 * Config value that enables the private request filter automatically when the server is reachable by others.
 */
export const AUTO_MODE = 'auto';

/**
 * @typedef {object} PrivateRequestFilterState
 * @property {boolean} enabled Whether the private request filter is enabled.
 * @property {string[]} autoReasons Why the filter was enabled automatically. Empty when it was set explicitly or is off.
 */

/**
 * Resolve the configured private request filter setting to an on/off state.
 * Explicit true/false values are used as they are. "auto" (and a missing value) turn the filter on
 * when the server listens on the network or user accounts are enabled.
 * @param {unknown} configValue Value of privateAddressWhitelist.mode from config.yaml or the environment.
 * @param {object} context Server settings that decide the automatic mode.
 * @param {boolean} context.listen Whether the server listens on the network.
 * @param {boolean} context.userAccounts Whether user accounts are enabled.
 * @returns {PrivateRequestFilterState} The resolved state.
 */
export function resolvePrivateRequestFilterState(configValue, { listen, userAccounts }) {
    const normalized = typeof configValue === 'string' ? configValue.trim().toLowerCase() : configValue;

    if (normalized === undefined || normalized === null || normalized === '' || normalized === AUTO_MODE) {
        const autoReasons = [];
        if (listen) {
            autoReasons.push('the server listens on the network');
        }
        if (userAccounts) {
            autoReasons.push('user accounts are enabled');
        }
        return { enabled: autoReasons.length > 0, autoReasons };
    }

    // Same reading as the other boolean config values: "false" is off, any other value by its truthiness
    const enabled = normalized === 'false' ? false : Boolean(normalized);
    return { enabled, autoReasons: [] };
}

/**
 * Initialize the private request filter by replacing the global HTTP and HTTPS agents with an instance of PrivateRequestAgent.
 * @param {object} options Options for initializing the private request filter.
 * @param {boolean} options.listen Whether the server listens on the network. Turns the filter on in "auto" mode and decides whether to warn when it is off.
 * @param {boolean} [options.userAccounts] Whether user accounts are enabled. Turns the filter on in "auto" mode.
 * @param {boolean|string} options.mode Private request filter mode: true, false or "auto".
 * @param {string[]} options.privateAddressWhitelist List of private IP addresses or CIDR ranges to allow.
 * @param {string[]} [options.dockerRanges] Addresses of the Docker host and networks. Allowed in "auto" mode only.
 * @param {boolean} options.logBlocked Whether to log blocked requests to the console.
 * @param {boolean} options.logAllowed Whether to log allowed requests to the console.
 * @param {boolean} options.allowUnresolvedHosts Whether to allow requests to hosts that cannot be resolved.
 * @param {boolean} options.enableKeepAlive Whether to enable HTTP/HTTPS keep-alive.
 * @param {boolean} [options.requestProxyEnabled] Whether a request proxy is enabled and owns outbound routing.
 * @returns {boolean} Whether the private request filter was enabled.
 */
export default function initPrivateRequestFilter({ listen, userAccounts, mode, privateAddressWhitelist, dockerRanges = [], logBlocked, logAllowed, allowUnresolvedHosts, enableKeepAlive, requestProxyEnabled }) {
    const { enabled, autoReasons } = resolvePrivateRequestFilterState(mode, { listen: !!listen, userAccounts: !!userAccounts });
    untrustedFilteringDelegated = enabled || !!requestProxyEnabled;
    filterAgent = null;
    configuredOnlyAgent = null;

    if (!enabled) {
        if (listen) {
            console.warn();
            console.warn(color.yellow('Warning: listen is enabled but private request filter is disabled. Server-side requests can reach any address in your network.'));
            console.warn(color.blue('To enable, set privateAddressWhitelist.mode to auto or true in config.yaml and restart the server.'));
        }
        return false;
    }

    const agentOptions = { privateAddressWhitelist, logBlocked, logAllowed, allowUnresolvedHosts, enableKeepAlive };
    const automaticRanges = autoReasons.length > 0 ? dockerRanges : [];
    const agent = new PrivateRequestAgent({ ...agentOptions, privateAddressWhitelist: [privateAddressWhitelist ?? [], automaticRanges].flat() });

    if (automaticRanges.length > 0 && !requestProxyEnabled) {
        configuredOnlyAgent = new PrivateRequestAgent(agentOptions);
    }

    http.globalAgent = agent;
    https.globalAgent = agent;
    filterAgent = agent;

    console.info();
    if (autoReasons.length > 0) {
        console.info(color.green(LOG_HEADER), `Enabled automatically because ${autoReasons.join(' and ')}.`);
        console.info(color.green(LOG_HEADER), 'Backends on other machines in your network need an entry in', color.blue('privateAddressWhitelist.allowedRanges'), 'in config.yaml.');
    } else {
        console.info(color.green(LOG_HEADER), 'Enabled');
    }
    if (agent.privateAddressWhitelist.length > 0) {
        console.info(color.green(LOG_HEADER), 'Allowed private addresses:', color.blue(agent.privateAddressWhitelist.join(', ')));
    }
    console.info();
    return true;
}
