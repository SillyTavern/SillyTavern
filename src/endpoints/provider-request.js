import { pipeline } from 'node:stream/promises';
import express from 'express';
import fetch from 'node-fetch';
import { SECRET_KEYS, getHostSecretKey, readSecret } from './secrets.js';

export const router = express.Router();

const METHODS = ['GET', 'POST'];
const AUTH_MODES = ['bearer', 'header'];
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const HEADER_VALUE = /^[\x20-\x7e]{0,2048}$/;
const AUTH_PREFIX = /^[\x20-\x7e]{0,32}$/;
// Headers that carry credentials or belong to the connection. They cannot be set by the caller.
const RESERVED_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'api-key', 'host', 'content-length', 'connection', 'transfer-encoding'];
// Routes that use the key of a built-in connection, so that it is not saved twice. Only these exact addresses,
// so that other requests to the same host still need a key that was saved for it.
const BUILT_IN_ROUTE_KEYS = Object.freeze({ 'https://api.openai.com/v1/decisions': SECRET_KEYS.OPENAI });
const ERROR_BODY_LIMIT = 16 * 1024;
const REQUEST_TIMEOUT = 5 * 60 * 1000;

/** A request that cannot be sent as described. Its message is safe to show to the user. */
export class ProviderRequestError extends Error {
    /**
     * @param {string} message Error message
     * @param {number} [status] HTTP status to answer with
     */
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

/**
 * Validates the auth description of a provider request.
 * @param {any} auth Auth description from the request body
 * @returns {{mode: string, name: string, prefix: string, optional: boolean}} Normalized auth description
 */
export function normalizeAuth(auth) {
    if (auth === undefined || auth === null) {
        return { mode: 'bearer', name: 'Authorization', prefix: 'Bearer ', optional: false };
    }
    if (typeof auth !== 'object' || !AUTH_MODES.includes(auth.mode)) {
        throw new ProviderRequestError('auth.mode must be "bearer" or "header".');
    }
    const optional = auth.optional === true;
    if (auth.mode === 'bearer') {
        return { mode: 'bearer', name: 'Authorization', prefix: 'Bearer ', optional };
    }
    if (typeof auth.name !== 'string' || !HEADER_NAME.test(auth.name)) {
        throw new ProviderRequestError('auth.name must be a valid header name.');
    }
    const prefix = auth.prefix ?? '';
    if (typeof prefix !== 'string' || !AUTH_PREFIX.test(prefix)) {
        throw new ProviderRequestError('auth.prefix must be a short text.');
    }
    return { mode: 'header', name: auth.name, prefix, optional };
}

/**
 * Validates the additional headers of a provider request.
 * @param {any} headers Headers from the request body
 * @param {string} authHeader Name of the header that carries the key
 * @returns {Record<string, string>} Headers to send
 */
function normalizeHeaders(headers, authHeader) {
    if (headers === undefined || headers === null) {
        return {};
    }
    if (typeof headers !== 'object' || Array.isArray(headers)) {
        throw new ProviderRequestError('headers must be an object.');
    }
    /** @type {Record<string, string>} */
    const result = {};
    for (const [name, value] of Object.entries(headers)) {
        if (!HEADER_NAME.test(name) || typeof value !== 'string' || !HEADER_VALUE.test(value)) {
            throw new ProviderRequestError(`Header "${name}" is not valid.`);
        }
        const lowerName = name.toLowerCase();
        if (RESERVED_HEADERS.includes(lowerName) || lowerName === authHeader.toLowerCase()) {
            throw new ProviderRequestError(`Header "${name}" cannot be set by the caller.`);
        }
        result[name] = value;
    }
    return result;
}

/**
 * Turns the body of a provider request into what is sent to the provider.
 * Checks everything that does not need the stored key.
 * @param {any} input Request body sent by the browser
 * @returns {{url: URL, secretKey: string, secretId: string|null, method: string, headers: Record<string, string>, body: string|undefined, auth: {mode: string, name: string, prefix: string, optional: boolean}}} Request description
 */
export function parseProviderRequest(input) {
    if (!input || typeof input !== 'object') {
        throw new ProviderRequestError('The request description is missing.');
    }

    let url;
    try {
        url = new URL(String(input.url ?? ''));
    } catch {
        throw new ProviderRequestError('url must be a full web address.');
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
        throw new ProviderRequestError('url must be an http or https address.');
    }
    if (url.username || url.password) {
        throw new ProviderRequestError('url must not contain a user name or password.');
    }

    const method = String(input.method ?? 'POST').toUpperCase();
    if (!METHODS.includes(method)) {
        throw new ProviderRequestError(`method must be one of: ${METHODS.join(', ')}.`);
    }

    const auth = normalizeAuth(input.auth);
    const headers = normalizeHeaders(input.headers, auth.name);

    /** @type {string|undefined} */
    let body = undefined;
    if (input.body !== undefined && input.body !== null) {
        if (method === 'GET') {
            throw new ProviderRequestError('A GET request cannot have a body.');
        }
        const hasContentType = Object.keys(headers).some(name => name.toLowerCase() === 'content-type');
        if (typeof input.body === 'string') {
            body = input.body;
            if (!hasContentType) headers['Content-Type'] = 'text/plain; charset=utf-8';
        } else if (typeof input.body === 'object') {
            body = JSON.stringify(input.body);
            if (!hasContentType) headers['Content-Type'] = 'application/json';
        } else {
            throw new ProviderRequestError('body must be an object or a text.');
        }
    }

    if (input.secretId !== undefined && input.secretId !== null && (typeof input.secretId !== 'string' || !input.secretId)) {
        throw new ProviderRequestError('secretId must be the id of a saved key.');
    }

    const secretKey = BUILT_IN_ROUTE_KEYS[url.origin + url.pathname] ?? getHostSecretKey(url.host);
    return { url, secretKey, secretId: input.secretId ?? null, method, headers, body, auth };
}

/**
 * Removes the key from a text that goes back to the browser or into the log.
 * @param {string} text Text to clean
 * @param {string} key Stored key
 * @returns {string} Text without the key
 */
function redactKey(text, key) {
    return key ? text.split(key).join('[redacted key]') : text;
}

/**
 * Sends a request to a provider with the key the user saved for the host of that provider.
 * The key never reaches the browser, and it is only ever sent to the host it was saved for.
 */
router.post('/send', async (request, response) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    const onClose = () => controller.abort();
    response.once('close', onClose);
    let key = '';

    try {
        const { url, secretKey, secretId, method, headers, body, auth } = parseProviderRequest(request.body);

        key = readSecret(request.user.directories, secretKey, secretId) ?? '';
        // A local server often has no key. Without one, only a JSON request or its list of models can be asked for, as with a Custom connection.
        const isJsonRequest = method === 'POST' && typeof request.body.body === 'object' && request.body.body !== null;
        const isModelList = method === 'GET' && url.pathname.endsWith('/models');
        if (!key && (secretId || !(auth.optional && (isJsonRequest || isModelList)))) {
            throw new ProviderRequestError(secretId ? `The selected key for ${url.host} is not saved anymore.` : `No key is saved for ${url.host}.`);
        }

        console.debug(`Provider request: ${method} ${url.origin}${url.pathname}`);

        const result = await fetch(url, {
            method,
            headers: key ? { ...headers, [auth.name]: `${auth.prefix}${key}` } : headers,
            body,
            // A request that carries a key is not passed on to another address.
            redirect: 'error',
            signal: controller.signal,
        });

        // The real status travels in a header: a 401 of the provider must not look like a 401 of SillyTavern.
        response.set('X-Provider-Status', String(result.status));
        response.set('Cache-Control', 'no-store');
        const contentType = result.headers.get('content-type');
        if (contentType) {
            response.set('Content-Type', contentType);
        }
        const retryAfter = result.headers.get('retry-after');
        if (retryAfter) {
            response.set('Retry-After', retryAfter);
        }

        if (!result.ok) {
            const text = (await result.text()).slice(0, ERROR_BODY_LIMIT);
            console.warn(`Provider request to ${url.host} failed: ${result.status} ${result.statusText}`);
            return response.status(502).send(redactKey(text, key));
        }

        response.status(200);
        if (!result.body) {
            return response.end();
        }
        await pipeline(result.body, response);
    } catch (error) {
        if (response.destroyed) {
            return;
        }
        if (response.headersSent) {
            return response.destroy();
        }
        response.removeHeader('X-Provider-Status');
        response.removeHeader('Retry-After');
        if (error instanceof ProviderRequestError) {
            return response.status(error.status).json({ error: error.message });
        }
        console.error('Provider request failed:', redactKey(String(error?.message ?? error), key));
        return response.status(502).json({ error: 'The provider could not be reached.' });
    } finally {
        clearTimeout(timer);
        response.off('close', onClose);
    }
});
