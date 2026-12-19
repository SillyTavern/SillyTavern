import { Readable } from 'node:stream';
import fetch from 'node-fetch';
import { Client, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createAgentSelector } from '../private-request-filter.js';
import { getVersion } from '../util.js';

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
const ERROR_TEXT_LIMIT = 500;
// Enough for large images. The answer of a server has to fit into the memory.
const RESPONSE_SIZE_LIMIT = 50 * 1024 * 1024;
const PROGRAM_OUTPUT_LIMIT = 4 * 1024;
const MIN_REDACTED_LENGTH = 8;

/** A problem with an MCP server. Its message has no stored keys in it and can be shown to the user. */
export class McpServerError extends Error {
    /**
     * @param {string} message Error message
     * @param {{needsLogin?: boolean}} [options] Whether the server did not accept the login
     */
    constructor(message, { needsLogin = false } = {}) {
        super(message);
        this.needsLogin = needsLogin;
    }
}

/**
 * Open sessions, by user and connection.
 * @type {Map<string, Promise<McpSession>>}
 */
const sessions = new Map();

/** @type {ReturnType<typeof getVersion>|null} */
let version = null;

/**
 * Creates a stream that stops when a server sends too much.
 * @returns {TransformStream<Uint8Array, Uint8Array>} Stream for the answer
 */
function createSizeLimit() {
    let size = 0;
    return new TransformStream({
        transform(chunk, controller) {
            size += chunk.length;
            size > RESPONSE_SIZE_LIMIT ? controller.error(new McpServerError('The answer of the server is too large.')) : controller.enqueue(chunk);
        },
    });
}

/**
 * Creates what sends the requests of the MCP client, the same way as all other requests of the server.
 * The built-in fetch would go past the private request filter and the request proxy.
 * @param {string} address Address of the server that the user entered. A server on the internet cannot lead into the private network.
 * @returns {(url: string|URL, init?: RequestInit) => Promise<Response>} Sends a request
 */
function createServerFetch(address) {
    const agent = createAgentSelector(address);
    return async (url, init) => {
        const response = await fetch(url, /** @type {any} */ ({ ...init, agent }));
        const hasBody = response.body && ![204, 205, 304].includes(response.status);
        return new Response(hasBody ? /** @type {any} */ (Readable.toWeb(/** @type {Readable} */ (response.body))).pipeThrough(createSizeLimit()) : null, {
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers],
        });
    };
}

/**
 * Creates the transport of a connection.
 * @param {McpConnection} connection The connection
 * @param {McpCredentials} credentials Stored values of the connection
 * @returns {{transport: StreamableHTTPClientTransport|StdioClientTransport, getProgramOutput: () => string}} Transport
 */
function createTransport(connection, credentials) {
    if (connection.type === 'http') {
        const headers = 'name' in connection.auth && credentials.key
            ? { [connection.auth.name]: connection.auth.prefix + credentials.key }
            : {};
        const transport = new StreamableHTTPClientTransport(new URL(connection.url), { fetch: createServerFetch(connection.url), requestInit: { headers } });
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
 * Turns an error into one that can be shown to the user.
 * @param {any} error Original error
 * @param {McpCredentials} credentials Stored values, removed from the message
 * @param {string} [programOutput] Last output of a local program
 * @returns {McpServerError} Error for the user
 */
function toServerError(error, credentials, programOutput = '') {
    if (error instanceof McpServerError) {
        return error;
    }
    if (error instanceof UnauthorizedError || (error instanceof SdkHttpError && [401, 403].includes(error.status))) {
        return new McpServerError('The server did not accept the login. Check the key of this connection.', { needsLogin: true });
    }
    if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
        return new McpServerError('The server did not answer in time.');
    }
    if (error?.code === 'ENOENT') {
        return new McpServerError('The program or its folder was not found.');
    }

    const values = [credentials.key, ...Object.values(credentials.env).filter(x => x.length >= MIN_REDACTED_LENGTH)];
    const redact = text => values.filter(Boolean).reduce((result, value) => result.replaceAll(value, '[redacted]'), text);
    const message = redact(String(error?.message ?? error)).slice(0, ERROR_TEXT_LIMIT);
    const output = redact(programOutput).slice(-ERROR_TEXT_LIMIT);
    return new McpServerError(output ? `${message}\n${output}` : message);
}

/**
 * Connects to a server.
 * @param {McpConnection} connection The connection
 * @param {McpCredentials} credentials Stored values of the connection
 * @param {() => void} onClose Called when the session ended
 * @returns {Promise<McpSession>} The session
 */
async function openSession(connection, credentials, onClose) {
    const { transport, getProgramOutput } = createTransport(connection, credentials);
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
        throw toServerError(error, credentials, getProgramOutput());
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
            throw toServerError(error, credentials);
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
        const session = openSession(connection, credentials, forget);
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
