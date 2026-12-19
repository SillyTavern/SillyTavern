import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { SecretManager } from '../endpoints/secrets.js';
import { normalizeAuth } from '../endpoints/provider-request.js';
import { uuidv4 } from '../util.js';

/**
 * @typedef {object} McpHttpConnection A server that is reached over the network.
 * @property {string} id Unique id
 * @property {string} name Name shown to the user
 * @property {'http'} type Kind of connection
 * @property {string} url Address of the server
 * @property {{mode: 'none'}|{mode: string, name: string, prefix: string}} auth How the stored key is sent
 */

/**
 * @typedef {object} McpLocalConnection A program on this computer that is started by SillyTavern.
 * @property {string} id Unique id
 * @property {string} name Name shown to the user
 * @property {'stdio'} type Kind of connection
 * @property {string} command Program to start
 * @property {string[]} args Arguments of the program
 * @property {string} cwd Folder the program runs in, empty for the folder of SillyTavern
 */

/** @typedef {McpHttpConnection|McpLocalConnection} McpConnection */

/**
 * @typedef {object} McpCredentials
 * @property {string} key Key of a server that is reached over the network
 * @property {Record<string, string>} env Environment variables of a local program
 */

const CONNECTIONS_FILE = 'mcp.json';
const SECRET_PREFIX = 'mcp_';
const MAX_NAME_LENGTH = 100;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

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

    if (!input.auth || input.auth.mode === 'none') {
        return { type: 'http', url: url.href, auth: { mode: 'none' } };
    }
    try {
        return { type: 'http', url: url.href, auth: normalizeAuth(input.auth) };
    } catch (error) {
        throw new McpInputError(error.message);
    }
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
    }

    /**
     * Gets all connections of the user.
     * @returns {McpConnection[]} Connections
     */
    list() {
        if (!fs.existsSync(this.filePath)) {
            return [];
        }
        return JSON.parse(fs.readFileSync(this.filePath, 'utf8')).connections;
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
     * Gets the stored key and environment variables of a connection.
     * @param {string} id Id of the connection
     * @returns {McpCredentials} Credentials, must not be sent to the browser
     */
    getCredentials(id) {
        const stored = this.secrets.readSecret(SECRET_PREFIX + id, null);
        return { key: '', env: {}, ...(stored ? JSON.parse(stored) : {}) };
    }

    /**
     * Describes a connection for the browser, without its stored values.
     * @param {McpConnection} connection The connection
     * @returns {McpConnection & {target: string, hasKey: boolean, env: string[]}} Description
     */
    describe(connection) {
        const { key, env } = this.getCredentials(connection.id);
        return { ...connection, target: getTarget(connection), hasKey: !!key, env: Object.keys(env) };
    }

    /**
     * Adds a connection, or changes the one with the same id.
     * @param {any} input Connection sent by the browser. A `key` or an `env` value that is not sent stays as it is.
     * @returns {McpConnection} The stored connection
     */
    save(input) {
        const previous = input.id ? this.get(input.id) : null;
        const name = readText(input.name, 'The name').slice(0, MAX_NAME_LENGTH);
        const details = input.type === 'stdio' ? readLocalConnection(input) : readHttpConnection(input);
        /** @type {McpConnection} */
        const connection = { id: previous?.id ?? uuidv4(), name, ...details };

        this.#saveCredentials(connection, previous, input);
        this.#write(previous
            ? this.list().map(x => x.id === connection.id ? connection : x)
            : [...this.list(), connection]);
        return connection;
    }

    /**
     * Removes a connection and its stored values.
     * @param {string} id Id of the connection
     */
    delete(id) {
        this.get(id);
        this.secrets.deleteSecret(SECRET_PREFIX + id, null);
        this.#write(this.list().filter(x => x.id !== id));
    }

    /**
     * Stores the key or the environment variables of a connection.
     * @param {McpConnection} connection The new connection
     * @param {McpConnection|null} previous The connection before the change
     * @param {any} input Connection sent by the browser
     */
    #saveCredentials(connection, previous, input) {
        const stored = previous ? this.getCredentials(previous.id) : { key: '', env: {} };
        /** @type {McpCredentials} */
        const credentials = { key: '', env: {} };

        if (connection.type === 'http') {
            // A stored key belongs to the server it was entered for. It does not move along to another one.
            const sameServer = previous?.type === 'http' && new URL(previous.url).origin === new URL(connection.url).origin;
            const key = readText(input.key, 'The key', { required: false }) || (sameServer ? stored.key : '');
            if (/[^\x20-\x7e]/.test(key)) {
                throw new McpInputError('The key contains characters that cannot be sent.');
            }
            credentials.key = connection.auth.mode === 'none' ? '' : key;
        } else {
            const env = input.env ?? Object.fromEntries(Object.keys(stored.env).map(x => [x, null]));
            for (const [name, value] of Object.entries(env)) {
                if (!ENV_NAME.test(name)) {
                    throw new McpInputError(`"${name}" is not a valid name for an environment variable.`);
                }
                const text = value === null ? stored.env[name] : value;
                if (typeof text !== 'string' || text.includes('\0')) {
                    throw new McpInputError(`The environment variable "${name}" has no value.`);
                }
                credentials.env[name] = text;
            }
        }

        const secretKey = SECRET_PREFIX + connection.id;
        this.secrets.deleteSecret(secretKey, null);
        if (credentials.key || Object.keys(credentials.env).length) {
            this.secrets.writeSecret(secretKey, JSON.stringify(credentials), connection.name);
        }
    }

    /**
     * @param {McpConnection[]} connections Connections to store
     */
    #write(connections) {
        writeFileAtomicSync(this.filePath, JSON.stringify({ connections }, null, 4), 'utf8');
    }
}
