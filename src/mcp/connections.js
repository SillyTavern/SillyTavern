import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { SecretManager } from '../endpoints/secrets.js';
import { listExtensionManifests } from '../extension-manifests.js';
import { uuidv4 } from '../util.js';

/**
 * @typedef {object} McpHttpConnection A server that is reached over the network.
 * @property {string} id Unique id
 * @property {string} name Name shown to the user
 * @property {'http'} type Kind of connection
 * @property {string} url Address of the server
 * @property {McpAuth} auth How SillyTavern logs in
 * @property {string} [extension] Extension that brings the connection
 */

/**
 * How SillyTavern logs in to a server.
 * - "auto": without a login, or the user signs in with the browser if the server asks for it
 * - "key": with a key that the user got from the server
 * - "client": with a client ID and secret, without a user
 * @typedef {object} McpAuth
 * @property {'auto'|'key'|'client'} mode Kind of login
 * @property {string} [clientId] Id of an app at the login server. Optional for "auto", most servers let SillyTavern register itself.
 * @property {string} [scope] Rights to ask for, if the server does not say which ones it needs
 */

/**
 * @typedef {object} McpLocalConnection A program on this computer that is started by SillyTavern.
 * @property {string} id Unique id
 * @property {string} name Name shown to the user
 * @property {'stdio'} type Kind of connection
 * @property {string} command Program to start
 * @property {string[]} args Arguments of the program
 * @property {string} cwd Folder the program runs in, empty for the folder of SillyTavern
 * @property {undefined} [extension] Extensions cannot bring programs
 */

/** @typedef {McpHttpConnection|McpLocalConnection} McpConnection */

/**
 * @typedef {object} McpCredentials
 * @property {string} key Key of a server that is reached over the network
 * @property {Record<string, string>} env Environment variables of a local program
 * @property {Record<string, string>} headers Additional headers for a server that is reached over the network
 * @property {McpLoginData} login What belongs to a login in the browser or with a client ID
 * @property {string} [server] For the connection of an extension: server that the values belong to
 * @property {McpAuth} [auth] For the connection of an extension: how the user wants to log in
 */

/**
 * @typedef {object} McpLoginData
 * @property {string} [clientSecret] Client secret or private key that the user entered
 * @property {string} [issuer] Login server that the client ID of the user belongs to
 * @property {import('@modelcontextprotocol/client').StoredOAuthClientInformation} [client] App that SillyTavern registered itself
 * @property {string} [redirectUrl] Address the app was registered with
 * @property {import('@modelcontextprotocol/client').StoredOAuthTokens} [tokens] Tokens of the user
 */

const CONNECTIONS_FILE = 'mcp.json';
const SECRET_PREFIX = 'mcp_';
const MAX_NAME_LENGTH = 100;
const LOGIN_MODES = ['auto', 'key', 'client'];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
// Headers that belong to the request itself
const RESERVED_HEADERS = ['host', 'content-length', 'content-type', 'accept', 'connection', 'transfer-encoding'];
const PRINTABLE = /^[\x20-\x7e]*$/;

/** A request that cannot be done as described. Its message is safe to show to the user. */
export class McpInputError extends Error { }

/**
 * Reads a text from the input.
 * @param {any} value Value to read
 * @param {string} label What the value is, for the error message
 * @param {{required?: boolean}} [options] Whether the text can be empty
 * @returns {string} The text
 */
function readText(value, label, { required = true } = {}) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new McpInputError(`${label} must be a text.`);
    }
    const text = (value ?? '').trim();
    if (required && !text) {
        throw new McpInputError(`${label} is missing.`);
    }
    if (text.includes('\0')) {
        throw new McpInputError(`${label} is not valid.`);
    }
    return text;
}

/** @returns {McpCredentials} Credentials without any values */
const createCredentials = () => ({ key: '', env: {}, headers: {}, login: {} });

/**
 * @param {McpConnection} connection The connection
 * @returns {string} What the stored values of the connection belong to
 */
const getServer = connection => connection.type === 'http' ? new URL(connection.url).origin : 'local';

/**
 * Gets what identifies the server a connection leads to. A page or a permission for one server does not count for another one.
 * The chat keeps it, so it does not tell the address.
 * @param {McpConnection} connection The connection
 * @returns {string} The same text as long as the connection leads to the same server
 */
export function getTarget(connection) {
    const target = connection.type === 'http' ? connection.url : [connection.command, connection.args, connection.cwd];
    return createHash('sha256').update(JSON.stringify(target)).digest('hex').slice(0, 16);
}

/**
 * @param {McpConnection} a A connection
 * @param {McpConnection} b Another connection
 * @returns {boolean} Whether a login for one of them also belongs to the other one
 */
function hasSameLogin(a, b) {
    return a.type === 'http' && b.type === 'http' && a.url === b.url && JSON.stringify(a.auth) === JSON.stringify(b.auth);
}

/**
 * Reads values that are stored by name.
 * @param {any} input Values sent by the browser, null for one that stays as it is. Without it, all stay as they are.
 * @param {Record<string, string>} stored Stored values
 * @param {string} label What the values are, for the error message
 * @param {(name: string) => boolean} isName Whether a name is allowed
 * @param {(value: string) => boolean} isValue Whether a value is allowed
 * @returns {Record<string, string>} The values
 */
function readSecretValues(input, stored, label, isName, isValue) {
    return Object.fromEntries(Object.entries(input ?? stored).map(([name, value]) => {
        if (!isName(name)) {
            throw new McpInputError(`"${name}" is not a valid name for this ${label}.`);
        }
        const text = value ?? stored[name];
        if (typeof text !== 'string' || !isValue(text)) {
            throw new McpInputError(`The ${label} "${name}" has no valid value.`);
        }
        return [name, text];
    }));
}

/**
 * Reads the address and the login of a server that is reached over the network.
 * @param {any} input Connection sent by the browser
 * @returns {Pick<McpHttpConnection, 'type'|'url'|'auth'>} The checked values
 */
function readHttpConnection(input) {
    let url;
    try {
        url = new URL(readText(input.url, 'The address'));
    } catch (error) {
        throw error instanceof McpInputError ? error : new McpInputError('The address must be a full web address.');
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
        throw new McpInputError('The address must start with http:// or https://.');
    }
    if (url.username || url.password) {
        throw new McpInputError('The address must not contain a user name or password.');
    }
    url.hash = '';

    const mode = input.auth?.mode ?? 'auto';
    if (!LOGIN_MODES.includes(mode)) {
        throw new McpInputError('This kind of login is not known.');
    }
    if (mode === 'key') {
        return { type: 'http', url: url.href, auth: { mode } };
    }
    const clientId = readText(input.auth?.clientId, 'The client ID', { required: mode === 'client' });
    const scope = readText(input.auth?.scope, 'The scope', { required: false });
    return { type: 'http', url: url.href, auth: { mode, clientId, scope } };
}

/**
 * Reads how a local program is started. The arguments stay a list, they never go through a shell.
 * @param {any} input Connection sent by the browser
 * @returns {Pick<McpLocalConnection, 'type'|'command'|'args'|'cwd'>} The checked values
 */
function readLocalConnection(input) {
    const args = input.args ?? [];
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
        throw new McpInputError('The arguments must be a list of texts.');
    }
    const cwd = readText(input.cwd, 'The folder', { required: false });
    if (cwd && !path.isAbsolute(cwd)) {
        throw new McpInputError('The working directory must be a full path.');
    }
    return { type: 'stdio', command: readText(input.command, 'The program'), args, cwd };
}

/**
 * Stores the MCP connections of one user. Keys and environment variables are kept with the other secrets,
 * so the connections can be shown, backed up and exported without them.
 */
export class McpConnectionStore {
    /**
     * @param {import('../users.js').UserDirectoryList} directories Directories of the user
     */
    constructor(directories) {
        this.filePath = path.join(directories.root, CONNECTIONS_FILE);
        this.secrets = new SecretManager(directories);
        this.directories = directories;
    }

    /** @returns {McpConnection[]} Connections that the user added */
    #listOwn() {
        if (!fs.existsSync(this.filePath)) {
            return [];
        }
        return JSON.parse(fs.readFileSync(this.filePath, 'utf8')).connections;
    }

    /** @returns {McpHttpConnection[]} Connections that extensions name in their manifest */
    #listOfExtensions() {
        return listExtensionManifests(this.directories).flatMap(({ extension, manifest }) => Object.entries(manifest.mcp_servers ?? {}).flatMap(([key, server]) => {
            try {
                const name = readText(server.name || key, 'The name').slice(0, MAX_NAME_LENGTH);
                const auth = { mode: server.login, clientId: server.client_id, scope: server.scope };
                return [{ id: `${extension}/${key}`, name, ...readHttpConnection({ url: server.url, auth }), extension }];
            } catch (error) {
                console.warn(`The MCP server "${key}" of the extension ${extension} cannot be used:`, error.message);
                return [];
            }
        }));
    }

    /**
     * Gets all connections of the user.
     * @returns {McpConnection[]} Connections
     */
    list() {
        const ofExtensions = this.#listOfExtensions().map(connection => ({ ...connection, auth: this.#readStored(connection)?.auth ?? connection.auth }));
        return [...this.#listOwn(), ...ofExtensions];
    }

    /**
     * Gets what is stored for the connection of an extension. When an update of the extension leads
     * to another server, the values of the user do not go there.
     * @param {McpHttpConnection} connection The connection
     * @returns {McpCredentials|null} Stored values
     */
    #readStored(connection) {
        const stored = JSON.parse(this.secrets.readSecret(SECRET_PREFIX + connection.id, null) || 'null');
        return stored?.server === getServer(connection) ? stored : null;
    }

    /**
     * Gets one connection.
     * @param {string} id Id of the connection
     * @returns {McpConnection} The connection
     */
    get(id) {
        const connection = this.list().find(x => x.id === id);
        if (!connection) {
            throw new McpInputError('This connection does not exist.');
        }
        return connection;
    }

    /**
     * Gets a connection, if it still leads to the server that the browser means.
     * @param {string} id Id of the connection
     * @param {string} target What identifies the server, see getTarget()
     * @returns {McpConnection} The connection
     */
    getForTarget(id, target) {
        const connection = this.get(id);
        if (getTarget(connection) !== target) {
            throw new McpInputError('This connection leads to another server now, so nothing was sent.');
        }
        return connection;
    }

    /**
     * Gets the stored secret values of a connection.
     * @param {string} id Id of the connection
     * @returns {McpCredentials} Credentials, must not be sent to the browser
     */
    getCredentials(id) {
        const connection = this.#listOfExtensions().find(x => x.id === id);
        const stored = connection
            ? this.#readStored(connection)
            : JSON.parse(this.secrets.readSecret(SECRET_PREFIX + id, null) || 'null');
        return { ...createCredentials(), ...stored };
    }

    /**
     * Describes a connection for the browser, without its stored values.
     * @param {McpConnection} connection The connection
     * @returns {McpConnection & {target: string, hasKey: boolean, hasClientSecret: boolean, isSignedIn: boolean, env: string[], headers: string[]}} Description
     */
    describe(connection) {
        const { key, env, headers, login } = this.getCredentials(connection.id);
        return {
            ...connection,
            target: getTarget(connection),
            hasKey: !!key,
            hasClientSecret: !!login.clientSecret,
            isSignedIn: connection.type === 'http' && connection.auth.mode === 'auto' && !!login.tokens,
            env: Object.keys(env),
            headers: Object.keys(headers),
        };
    }

    /**
     * Adds a connection, or changes the one with the same id. Of the connection of an extension, only the login can be changed.
     * @param {any} input Connection sent by the browser. Secret values that are not sent stay as they are.
     * @returns {McpConnection} The stored connection
     */
    save(input) {
        const previous = input.id ? this.get(input.id) : null;
        if (previous?.extension) {
            const connection = { ...previous, ...readHttpConnection({ ...input, url: previous.url }) };
            this.#saveInput(connection, previous, input);
            return connection;
        }
        const name = readText(input.name, 'The name').slice(0, MAX_NAME_LENGTH);
        const details = input.type === 'stdio' ? readLocalConnection(input) : readHttpConnection(input);
        /** @type {McpConnection} */
        const connection = { id: previous?.id ?? uuidv4(), name, ...details };

        this.#saveInput(connection, previous, input);
        this.#write(previous
            ? this.#listOwn().map(x => x.id === connection.id ? connection : x)
            : [...this.#listOwn(), connection]);
        return connection;
    }

    /**
     * Removes a connection and its stored values.
     * @param {string} id Id of the connection
     */
    delete(id) {
        if (this.get(id).extension) {
            throw new McpInputError('This connection belongs to an extension. Turn it off, or remove the extension.');
        }
        this.secrets.deleteSecret(SECRET_PREFIX + id, null);
        this.#write(this.#listOwn().filter(x => x.id !== id));
    }

    /**
     * Stores what a login gave us. Does nothing if the login of the connection was changed or removed in the meantime.
     * @param {McpHttpConnection} connection Connection that was used for the login
     * @param {Partial<McpLoginData>} changes Values to change, undefined to remove one
     */
    saveLogin(connection, changes) {
        const current = this.list().find(x => x.id === connection.id);
        if (current && hasSameLogin(current, connection)) {
            const credentials = this.getCredentials(connection.id);
            this.#writeCredentials(current, { ...credentials, login: { ...credentials.login, ...changes } });
        }
    }

    /**
     * Stores the secret values the user entered.
     * @param {McpConnection} connection The new connection
     * @param {McpConnection|null} previous The connection before the change
     * @param {any} input Connection sent by the browser
     */
    #saveInput(connection, previous, input) {
        // Stored values belong to the server they were entered for. They do not move along to another one.
        const isSameServer = previous && getServer(previous) === getServer(connection);
        const stored = isSameServer ? this.getCredentials(previous.id) : createCredentials();

        if (connection.type === 'stdio') {
            const env = readSecretValues(input.env, stored.env, 'environment variable', name => ENV_NAME.test(name), value => !value.includes('\0'));
            this.#writeCredentials(connection, { ...createCredentials(), env });
            return;
        }

        const { mode, clientId } = connection.auth;
        const key = mode === 'key' ? readText(input.key, 'The key', { required: false }) || stored.key : '';
        if (!PRINTABLE.test(key)) {
            throw new McpInputError('The key contains characters that cannot be sent.');
        }
        const isAllowedHeader = name => HEADER_NAME.test(name) && !RESERVED_HEADERS.includes(name.toLowerCase());
        const headers = readSecretValues(input.headers, stored.headers, 'header', isAllowedHeader, value => PRINTABLE.test(value));

        const clientSecret = clientId ? readText(input.clientSecret, 'The client secret', { required: false }) : '';
        const isSameClient = previous?.type === 'http' && previous.auth.clientId === clientId;
        const login = isSameServer && hasSameLogin(previous, connection) && !clientSecret
            ? stored.login
            : { clientSecret: clientSecret || (isSameClient && clientId ? stored.login.clientSecret : undefined) };
        this.#writeCredentials(connection, { ...createCredentials(), key, headers, login });
    }

    /**
     * @param {McpConnection} connection The connection
     * @param {McpCredentials} credentials Values to store
     */
    #writeCredentials(connection, credentials) {
        const secretKey = SECRET_PREFIX + connection.id;
        // Values that are not set are left out
        const value = JSON.stringify(connection.extension ? { ...credentials, server: getServer(connection), auth: connection.auth } : credentials);
        this.secrets.deleteSecret(secretKey, null);
        if (value !== JSON.stringify(createCredentials())) {
            this.secrets.writeSecret(secretKey, value, connection.name);
        }
    }

    /**
     * @param {McpConnection[]} connections Connections to store
     */
    #write(connections) {
        writeFileAtomicSync(this.filePath, JSON.stringify({ connections }, null, 4), 'utf8');
    }
}
