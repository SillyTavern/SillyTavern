import { Client, SdkHttpError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { getVersion } from '../util.js';
import { createAuthProvider, rememberMissingRights } from './login.js';
import { createServerFetch, toServerError } from './requests.js';

/** @typedef {import('./connections.js').McpConnection} McpConnection */
/** @typedef {import('./connections.js').McpCredentials} McpCredentials */

/**
 * @typedef {object} McpSession
 * @property {Client} client Connected client
 * @property {() => Promise<void>} close Ends the session
 */

const CONNECT_TIMEOUT = 30 * 1000;
const CALL_TIMEOUT = 5 * 60 * 1000;
const CLOSE_TIMEOUT = 5 * 1000;
// Where the key goes in the address. A URL turns the brackets in its path into codes.
const KEY_PLACEHOLDER = /\{key\}|%7Bkey%7D/i;
const PROGRAM_OUTPUT_LIMIT = 4 * 1024;

/**
 * Open sessions, by user and connection.
 * @type {Map<string, Promise<McpSession>>}
 */
const sessions = new Map();

/** @type {ReturnType<typeof getVersion>|null} */
let version = null;

/**
 * Creates the transport of a connection.
 * @param {import('./connections.js').McpConnectionStore} store Connections of the user
 * @param {McpConnection} connection The connection
 * @param {McpCredentials} credentials Stored values of the connection
 * @returns {{transport: StreamableHTTPClientTransport|StdioClientTransport, getProgramOutput: () => string}} Transport
 */
function createTransport(store, connection, credentials) {
    if (connection.type === 'http') {
        const { key, headers } = credentials;
        const url = connection.url.replace(KEY_PLACEHOLDER, encodeURIComponent(key));
        const isKeyInUrl = url !== connection.url;
        const transport = new StreamableHTTPClientTransport(new URL(url), {
            fetch: createServerFetch(url),
            requestInit: { headers: { ...(key && !isKeyInUrl ? { Authorization: `Bearer ${key}` } : {}), ...headers } },
            authProvider: createAuthProvider(store, connection),
        });
        return { transport, getProgramOutput: () => '' };
    }

    const transport = new StdioClientTransport({
        command: connection.command,
        args: connection.args,
        cwd: connection.cwd || undefined,
        env: credentials.env,
        stderr: 'pipe',
    });
    // The last lines a program prints are often the only hint why it did not start.
    let output = '';
    transport.stderr?.on('data', chunk => output = (output + chunk).slice(-PROGRAM_OUTPUT_LIMIT));
    return { transport, getProgramOutput: () => output.trim() };
}

/**
 * Connects to a server.
 * @param {import('./connections.js').McpConnectionStore} store Connections of the user
 * @param {McpConnection} connection The connection
 * @param {McpCredentials} credentials Stored values of the connection
 * @param {() => void} onClose Called when the session ended
 * @returns {Promise<McpSession>} The session
 */
async function openSession(store, connection, credentials, onClose) {
    const { transport, getProgramOutput } = createTransport(store, connection, credentials);
    const { pkgVersion } = await (version ??= getVersion());
    const client = new Client({ name: 'SillyTavern', version: pkgVersion }, {
        // Uses the current protocol, and the older one for servers that do not know it yet.
        versionNegotiation: { mode: 'auto' },
        // SillyTavern has no way yet to let a server ask the user something in the middle of a call.
        inputRequired: { autoFulfill: false },
    });

    const close = async () => {
        if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
            await transport.terminateSession().catch(() => { });
        }
        await client.close();
    };

    client.onclose = onClose;
    try {
        await client.connect(transport, { timeout: CONNECT_TIMEOUT });
        return { client, close };
    } catch (error) {
        await client.close().catch(() => { });
        throw toServerError(error, connection, store.getCredentials(connection.id), getProgramOutput());
    }
}

/**
 * Gives access to the MCP servers of one user. Sessions open when they are first needed and are then reused.
 */
export class McpSessions {
    /**
     * @param {string} user Handle of the user
     * @param {import('./connections.js').McpConnectionStore} store Connections of the user
     */
    constructor(user, store) {
        this.user = user;
        this.store = store;
    }

    /**
     * Gets the tools a server offers right now.
     * @param {string} id Id of the connection
     * @returns {Promise<import('@modelcontextprotocol/client').Tool[]>} Tools
     */
    async listTools(id) {
        const { tools } = await this.#use(id, client => client.listTools({}, { cacheMode: 'refresh', timeout: CONNECT_TIMEOUT }));
        return tools;
    }

    /**
     * Runs a tool. A call that may have reached the tool is never sent a second time, since it may have changed something.
     * @param {string} id Id of the connection
     * @param {string} name Name of the tool
     * @param {Record<string, unknown>} args Arguments of the tool
     * @param {AbortSignal} signal Cancels the call
     * @returns {Promise<import('@modelcontextprotocol/client').CallToolResult>} Result of the tool
     */
    async callTool(id, name, args, signal) {
        return this.#use(id, client => client.callTool({ name, arguments: args }, { signal, timeout: CALL_TIMEOUT }));
    }

    /**
     * Ends the session of a connection, if there is one.
     * @param {string} id Id of the connection
     */
    async close(id) {
        const key = this.#getKey(id);
        const session = sessions.get(key);
        sessions.delete(key);
        await closeSession(session);
    }

    /**
     * @param {string} id Id of the connection
     * @returns {string} Key of the session
     */
    #getKey(id) {
        return JSON.stringify([this.user, id]);
    }

    /**
     * Does something with the session of a connection.
     * @template T
     * @param {string} id Id of the connection
     * @param {(client: Client) => Promise<T>} action What to do
     * @param {boolean} [isRetry] Whether this is the second attempt, with a new session
     * @returns {Promise<T>} Result of the action
     */
    async #use(id, action, isRetry = false) {
        const connection = this.store.get(id);
        const credentials = this.store.getCredentials(id);
        const { client } = await this.#open(connection, credentials);
        try {
            return await action(client);
        } catch (error) {
            const hadSession = client.transport instanceof StreamableHTTPClientTransport && !!client.transport.sessionId;
            const isForgotten = hadSession && error instanceof SdkHttpError && error.status === 404;
            if (isForgotten && !isRetry) {
                // The server does not know the session anymore, for example after a restart, so it did nothing yet.
                await this.close(id);
                return this.#use(id, action, true);
            }
            rememberMissingRights(this.store, id, error);
            throw toServerError(error, connection, this.store.getCredentials(id));
        }
    }

    /**
     * Gets the open session of a connection, or opens one.
     * @param {McpConnection} connection The connection
     * @param {McpCredentials} credentials Stored values of the connection
     * @returns {Promise<McpSession>} The session
     */
    #open(connection, credentials) {
        const key = this.#getKey(connection.id);
        const current = sessions.get(key);
        if (current) {
            return current;
        }

        const forget = () => {
            if (sessions.get(key) === session) {
                sessions.delete(key);
            }
        };
        const session = openSession(this.store, connection, credentials, forget);
        sessions.set(key, session);
        session.catch(forget);
        return session;
    }
}

/**
 * Closes a session without waiting forever for the server.
 * @param {Promise<McpSession>|undefined} session The session
 */
async function closeSession(session) {
    const closed = Promise.resolve(session).then(x => x?.close()).catch(() => { });
    let timer;
    await Promise.race([closed, new Promise(resolve => timer = setTimeout(resolve, CLOSE_TIMEOUT))]);
    clearTimeout(timer);
}

/**
 * Closes all sessions. Local programs end with them.
 */
export async function closeAllMcpSessions() {
    const open = [...sessions.values()];
    sessions.clear();
    await Promise.all(open.map(closeSession));
}
