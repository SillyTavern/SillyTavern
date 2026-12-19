import { Readable } from 'node:stream';
import fetch from 'node-fetch';
import { InsufficientScopeError, OAuthError, SdkError, SdkErrorCode, SdkHttpError, UnauthorizedError } from '@modelcontextprotocol/client';
import { createAgentSelector } from '../private-request-filter.js';

/** @typedef {import('./connections.js').McpConnection} McpConnection */
/** @typedef {import('./connections.js').McpCredentials} McpCredentials */

const ERROR_TEXT_LIMIT = 500;
// Enough for large images. The answer of a server has to fit into the memory.
const RESPONSE_SIZE_LIMIT = 50 * 1024 * 1024;
const MIN_REDACTED_LENGTH = 8;

const LOGIN_PROBLEMS = {
    auto: 'You need to sign in to this server.',
    key: 'The server did not accept the key of this connection.',
    client: 'The server did not accept the client ID and secret of this connection.',
};

/** A problem with an MCP server. Its message has no stored values in it and can be shown to the user. */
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
 * Creates a stream that stops when a server sends too much.
 * @param {number} limit Allowed size in bytes
 * @returns {TransformStream<Uint8Array, Uint8Array>} Stream for the answer
 */
function createSizeLimit(limit) {
    let size = 0;
    return new TransformStream({
        transform(chunk, controller) {
            size += chunk.length;
            size > limit ? controller.error(new McpServerError('The answer of the server is too large.')) : controller.enqueue(chunk);
        },
    });
}

/**
 * Creates what sends the requests of the MCP client, the same way as all other requests of the server.
 * The built-in fetch would go past the private request filter and the request proxy.
 * @param {string} address Address of the server that the user entered. A server on the internet cannot lead into the private network.
 * @param {number} [sizeLimit] How many bytes an answer can have
 * @returns {(url: string|URL, init?: RequestInit) => Promise<Response>} Sends a request
 */
export function createServerFetch(address, sizeLimit = RESPONSE_SIZE_LIMIT) {
    const agent = createAgentSelector(address);
    return async (url, init) => {
        const response = await fetch(url, /** @type {any} */ ({ ...init, agent }));
        const hasBody = response.body && ![204, 205, 304].includes(response.status);
        return new Response(hasBody ? /** @type {any} */ (Readable.toWeb(/** @type {Readable} */ (response.body))).pipeThrough(createSizeLimit(sizeLimit)) : null, {
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers],
        });
    };
}

/**
 * Creates the error for a login that the server did not accept.
 * @param {McpConnection} connection The connection
 * @returns {McpServerError} Error for the user
 */
export function createLoginError(connection) {
    return new McpServerError(LOGIN_PROBLEMS[connection.type === 'http' ? connection.auth.mode : 'key'], { needsLogin: true });
}

/**
 * Gets all stored values that must not be in a message.
 * @param {McpCredentials} credentials Stored values of a connection
 * @returns {string[]} Values
 */
function getSecretValues({ key, env, headers, login }) {
    const { clientSecret, client, tokens } = login;
    // Short ones are often harmless, like "1" or "true", and would make the message unreadable
    const others = [...Object.values(env), ...Object.values(headers)].filter(value => value.length >= MIN_REDACTED_LENGTH);
    return [key, encodeURIComponent(key), ...others, clientSecret, client?.client_secret, tokens?.access_token, tokens?.refresh_token].filter(x => !!x);
}

/**
 * Turns an error into one that can be shown to the user.
 * @param {any} error Original error
 * @param {McpConnection} connection The connection
 * @param {McpCredentials} credentials Stored values, removed from the message
 * @param {string} [programOutput] Last output of a local program
 * @returns {McpServerError} Error for the user
 */
export function toServerError(error, connection, credentials, programOutput = '') {
    if (error instanceof McpServerError) {
        return error;
    }
    if (error instanceof UnauthorizedError || error instanceof InsufficientScopeError || (error instanceof SdkHttpError && [401, 403].includes(error.status))) {
        return createLoginError(connection);
    }
    if ((error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) || error?.name === 'TimeoutError') {
        return new McpServerError('The server did not answer in time.');
    }
    if (error?.code === 'ENOENT') {
        return new McpServerError('The program or its folder was not found.');
    }

    const redact = text => getSecretValues(credentials).reduce((result, value) => result.replaceAll(value, '[redacted]'), text);
    const message = redact(String(error?.message ?? error)).slice(0, ERROR_TEXT_LIMIT);
    const output = redact(programOutput).slice(-ERROR_TEXT_LIMIT);
    return new McpServerError(output ? `${message}\n${output}` : message, { needsLogin: error instanceof OAuthError });
}
