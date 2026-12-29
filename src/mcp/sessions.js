import { AsyncLocalStorage } from 'node:async_hooks';
import { Client, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport, UrlElicitationRequiredError } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { getVersion } from '../util.js';
import { getTarget } from './connections.js';
import { loadServerIcon } from './icons.js';
import { createAuthProvider, rememberMissingRights } from './login.js';
import { createServerFetch, toServerError } from './requests.js';

/** @typedef {import('./connections.js').McpConnection} McpConnection */
/** @typedef {import('./connections.js').McpCredentials} McpCredentials */

/**
 * @typedef {object} McpSession
 * @property {Client} client Connected client
 * @property {((question: object) => Promise<object>)[]} askers Ask the user for the calls that are running, the latest one last
 * @property {() => Promise<void>} close Ends the session
 * @property {Promise<string>} [icon] Icon of the server, once it was needed
 */

const CONNECT_TIMEOUT = 30 * 1000;
const CALL_TIMEOUT = 5 * 60 * 1000;
// The client always wants a limit. This is the longest one, for what is limited in another way.
const NO_TIMEOUT = 2 ** 31 - 1;
const CLOSE_TIMEOUT = 5 * 1000;
// Where the key goes in the address. A URL turns the brackets in its path into codes.
const KEY_PLACEHOLDER = /\{key\}|%7Bkey%7D/i;
const PROGRAM_OUTPUT_LIMIT = 4 * 1024;

/** Tells servers that the pages of their tools can be shown. */
const APPS_EXTENSION = {
    id: 'io.modelcontextprotocol/ui',
    setup: context => context.capability({ mimeTypes: ['text/html;profile=mcp-app'] }),
};

/**
 * What asks the user for the call whose answer is being read. A question of a server does not say which call it belongs to,
 * but over HTTP it comes with the answer to this call.
 * @type {AsyncLocalStorage<(question: object) => Promise<object>>}
 */
const currentAsker = new AsyncLocalStorage();

/**
 * Open sessions with the server they lead to, by user and connection.
 * @type {Map<string, {target: string, session: Promise<McpSession>}>}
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
        capabilities: { elicitation: { form: {}, url: {} } },
        extensions: [APPS_EXTENSION],
    });
    const askers = [];
    client.setRequestHandler('elicitation/create', async ({ params }) => {
        const asker = currentAsker.getStore();
        // Local programs send everything over one line. There, the question goes to the call that started last.
        const ask = asker ? askers.find(x => x === asker) : askers.at(-1);
        return /** @type {any} */ (await ask?.(params)) ?? { action: 'cancel' };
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
        return { client, askers, close };
    } catch (error) {
        await client.close().catch(() => { });
        throw toServerError(error, connection, store.getCredentials(connection.id), getProgramOutput());
    }
}

/** Limits how long a call takes. The time the user needs for an answer does not count. */
class CallTimer {
    #timeout = new AbortController();
    #timer;
    #remaining = CALL_TIMEOUT;
    #startedAt = 0;
    #pauses = 0;

    /** @param {AbortSignal} signal Cancels the call */
    constructor(signal) {
        this.signal = AbortSignal.any([signal, this.#timeout.signal]);
        this.#start();
    }

    #start() {
        this.#startedAt = Date.now();
        this.#timer = setTimeout(() => this.#timeout.abort(new SdkError(SdkErrorCode.RequestTimeout, 'The call took too long.')), this.#remaining);
    }

    stop() {
        clearTimeout(this.#timer);
    }

    /**
     * @template T
     * @param {Promise<T>} answer Answer of the user
     * @returns {Promise<T>} The same answer
     */
    async pauseWhile(answer) {
        if (this.#pauses++ === 0) {
            this.stop();
            this.#remaining -= Date.now() - this.#startedAt;
        }
        try {
            return await answer;
        } finally {
            --this.#pauses === 0 && !this.signal.aborted && this.#start();
        }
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
     * @returns {Promise<{tools: import('@modelcontextprotocol/client').Tool[], hasFiles: boolean}>} Tools, and whether the server has files that they can link to
     */
    async listTools(id) {
        return this.#use(id, async ({ client }) => {
            const { tools } = await client.listTools({}, { cacheMode: 'refresh', timeout: CONNECT_TIMEOUT });
            return { tools, hasFiles: !!client.getServerCapabilities()?.resources };
        });
    }

    /**
     * Gets the icon of a server that is connected.
     * @param {string} id Id of the connection
     * @returns {Promise<string>} The icon as a data address, empty if there is none
     */
    async getIcon(id) {
        const session = await sessions.get(this.#getKey(id))?.session;
        if (!session) {
            return '';
        }
        const { type, url } = this.store.get(id);
        return session.icon ??= loadServerIcon(session.client.getServerVersion()?.icons ?? [], type === 'http' ? url.replace(KEY_PLACEHOLDER, '') : '');
    }

    /**
     * Reads something a server offers, for example the page that shows the results of a tool.
     * @param {string} id Id of the connection
     * @param {string} uri Address of the resource on the server
     * @returns {Promise<import('@modelcontextprotocol/client').ReadResourceResult>} Content of the resource
     */
    async readResource(id, uri) {
        return this.#use(id, ({ client }) => client.readResource({ uri }, { timeout: CONNECT_TIMEOUT }));
    }

    /**
     * Runs a tool. A call that may have reached the tool is never sent a second time, since it may have changed something.
     * @param {string} id Id of the connection
     * @param {string} name Name of the tool
     * @param {Record<string, unknown>} args Arguments of the tool
     * @param {import('./calls.js').McpCallContext} context How to cancel the call and to ask the user
     * @returns {Promise<import('@modelcontextprotocol/client').CallToolResult>} Result of the tool
     */
    async callTool(id, name, args, { signal, ask }) {
        const timer = new CallTimer(signal);
        const askUser = question => timer.pauseWhile(ask(question));
        const call = client => client.callTool({ name, arguments: args }, { signal: timer.signal, timeout: NO_TIMEOUT });
        try {
            return await this.#use(id, ({ client, askers }) => currentAsker.run(askUser, async () => {
                askers.push(askUser);
                try {
                    return await call(client);
                } catch (error) {
                    if (!(error instanceof UrlElicitationRequiredError)) {
                        throw error;
                    }
                    // The tool did nothing yet. It can run after the user was on these pages.
                    for (const page of error.elicitations) {
                        const { action } = await askUser({ ...page, mode: 'url' });
                        if (action !== 'accept') {
                            throw error;
                        }
                    }
                    return await call(client);
                } finally {
                    askers.splice(askers.indexOf(askUser), 1);
                }
            }));
        } finally {
            timer.stop();
        }
    }

    /**
     * Ends the session of a connection, if there is one.
     * @param {string} id Id of the connection
     */
    async close(id) {
        const key = this.#getKey(id);
        const current = sessions.get(key);
        sessions.delete(key);
        await closeSession(current?.session);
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
     * @param {(session: McpSession) => Promise<T>} action What to do
     * @param {boolean} [isRetry] Whether this is the second attempt, with a new session
     * @returns {Promise<T>} Result of the action
     */
    async #use(id, action, isRetry = false) {
        const connection = this.store.get(id);
        const credentials = this.store.getCredentials(id);
        const session = await this.#open(connection, credentials);
        const { client } = session;
        try {
            return await action(session);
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
        const target = getTarget(connection);
        const current = sessions.get(key);
        if (current?.target === target) {
            return current.session;
        }
        // An update of an extension can lead its connection to another server
        current && closeSession(current.session);

        const forget = () => {
            if (sessions.get(key)?.session === session) {
                sessions.delete(key);
            }
        };
        const session = openSession(this.store, connection, credentials, forget);
        sessions.set(key, { target, session });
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
    const open = [...sessions.values()].map(({ session }) => session);
    sessions.clear();
    await Promise.all(open.map(closeSession));
}
