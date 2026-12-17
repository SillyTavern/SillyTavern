import { TEXTGEN_TYPES } from './constants.js';
import { SECRET_KEYS, readSecret } from './endpoints/secrets.js';
import { getConfigValue } from './util.js';

/**
 * Secret keys of the local servers that Vector Storage, KoboldCpp transcription and web search call.
 * Their saved key is sent as a bearer token.
 */
const SECRET_KEYS_BY_TYPE = {
    [TEXTGEN_TYPES.VLLM]: SECRET_KEYS.VLLM,
    [TEXTGEN_TYPES.LLAMACPP]: SECRET_KEYS.LLAMACPP,
    [TEXTGEN_TYPES.KOBOLDCPP]: SECRET_KEYS.KOBOLDCPP,
};

export function getOverrideHeaders(urlHost) {
    const requestOverrides = getConfigValue('requestOverrides', []);
    const overrideHeaders = requestOverrides?.find((e) => e.hosts?.includes(urlHost))?.headers;
    if (overrideHeaders && urlHost) {
        return overrideHeaders;
    } else {
        return {};
    }
}

/**
 * Sets additional headers for the request.
 * @param {import('express').Request} request Original request body
 * @param {object} args New request arguments
 * @param {string|null} server API server for new request
 */
export function setAdditionalHeaders(request, args, server) {
    setAdditionalHeadersByType(args.headers, request.body.api_type, server, request.user.directories, request.body.secret_id);
}

/**
 *
 * @param {object} requestHeaders Request headers
 * @param {string} type API type
 * @param {string|null} server API server for new request
 * @param {import('./users.js').UserDirectoryList} directories User directories
 * @param {string|null} secretId Secret ID for the request (optional, used for some API types to determine which secret to use)
 */
export function setAdditionalHeadersByType(requestHeaders, type, server, directories, secretId = null) {
    const secretKey = SECRET_KEYS_BY_TYPE[type];
    const apiKey = secretKey ? readSecret(directories, secretKey, secretId) : '';
    const headers = apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {};

    if (typeof server === 'string' && server.length > 0) {
        try {
            const url = new URL(server);
            const overrideHeaders = getOverrideHeaders(url.host);

            if (overrideHeaders && Object.keys(overrideHeaders).length > 0) {
                Object.assign(headers, overrideHeaders);
            }
        } catch {
            // Do nothing
        }
    }

    Object.assign(requestHeaders, headers);
}
