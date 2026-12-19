import { event_types, eventSource, getRequestHeaders } from '../script.js';
import { t } from './i18n.js';
import { HOST_SECRET_PREFIX, SECRET_KEYS, getHostSecretKey, secret_state } from './secrets.js';

/**
 * Keyed provider requests: lets an extension talk to the API of a provider with a key the user saved for it.
 * The key is saved per host, stays on the server, and is only ever sent to the host it was saved for.
 */

export const PROVIDER_REQUEST_API_VERSION = 1;

/** Routes that use the key of a built-in connection, so that it is not saved twice. The server has the same list.
 * Functions, because this module and `secrets.js` import each other. */
const BUILT_IN_ROUTE_KEYS = Object.freeze({ 'https://api.openai.com/v1/decisions': () => SECRET_KEYS.OPENAI });

/**
 * @typedef {object} ProviderRequestAuth How the key is sent to the provider
 * @property {'bearer'|'header'} mode 'bearer' sends "Authorization: Bearer <key>", 'header' sends the key in the named header
 * @property {string} [name] Header name for the 'header' mode, e.g. "x-api-key"
 * @property {string} [prefix] Text in front of the key for the 'header' mode, e.g. "Token "
 * @property {boolean} [optional=false] Sends a POST request with a JSON body, or a GET request for a list of models (an address that ends with `/models`), even if no key is saved, e.g. to a local server
 */

/**
 * @typedef {object} ProviderRequest A request to the API of a provider
 * @property {string} url Full address of the API route. Its host decides which saved key is used.
 * @property {'GET'|'POST'} [method='POST'] HTTP method
 * @property {Record<string, string>} [headers] Additional headers. Credential headers cannot be set here.
 * @property {object|string} [body] Request body. An object is sent as JSON, a text as it is.
 * @property {ProviderRequestAuth} [auth] How the key is sent. Default: bearer.
 * @property {string} [secretId] Id of one of the keys saved for the host. Default: the active one.
 * @property {AbortSignal} [signal] Signal to cancel the request
 */

/**
 * Gets the host of a provider API address.
 * @param {string} url Address of the provider API
 * @returns {string} Host, with the port if there is one
 */
function getHost(url) {
    return new URL(url).host.toLowerCase();
}

/**
 * Gets the name under which the key for a provider API is saved.
 * @param {string} url Address of the provider API
 * @returns {string} Secret key name
 */
export function getProviderKeyName(url) {
    const { origin, pathname } = new URL(url);
    return BUILT_IN_ROUTE_KEYS[origin + pathname]?.() ?? getHostSecretKey(getHost(url));
}

/**
 * Checks if the user has saved a key for a provider API.
 * @param {string} url Address of the provider API
 * @returns {boolean} True if a key is saved for the host of the address
 */
export function hasProviderKey(url) {
    return !!secret_state[getProviderKeyName(url)];
}

/**
 * Creates a button that opens the key manager for a provider API.
 * The button shows whether a key is saved and is kept up to date while it is in the page.
 * @param {string} url Address of the provider API
 * @param {object} [options] Options
 * @param {string} [options.label] Button text
 * @returns {HTMLElement} Button element
 */
export function createProviderKeyButton(url, { label = t`API Key` } = {}) {
    const keyName = getProviderKeyName(url);
    const button = document.createElement('div');
    button.classList.add('menu_button', 'menu_button_icon', 'manage-api-keys');
    button.dataset.key = keyName;
    button.title = t`Key for ${getHost(url)}`;

    const icon = document.createElement('i');
    icon.classList.add('fa-solid', 'fa-key');
    const text = document.createElement('span');
    text.textContent = label;
    button.append(icon, text);

    button.classList.toggle('success', !!secret_state[keyName]);

    return button;
}

/** Shows on every provider key button in the page whether its key is saved. */
function updateProviderKeyButtons() {
    for (const button of document.querySelectorAll(`.manage-api-keys[data-key^="${HOST_SECRET_PREFIX}"]`)) {
        if (button instanceof HTMLElement) {
            button.classList.toggle('success', !!secret_state[button.dataset.key]);
        }
    }
}

[event_types.SECRET_WRITTEN, event_types.SECRET_DELETED, event_types.SECRET_ROTATED].forEach(event => eventSource.on(event, updateProviderKeyButtons));

/**
 * Sends a request to the API of a provider. The server adds the key that the user saved for the host.
 * @param {ProviderRequest} request Request to send
 * @returns {Promise<Response>} Answer of the provider, with its own status code
 * @throws {Error} If the request could not be sent, e.g. because no key is saved for the host
 */
export async function sendProviderRequest({ url, method = 'POST', headers, body, auth, secretId, signal }) {
    const response = await fetch('/api/provider-request/send', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ url, method, headers, body, auth, secretId }),
        signal,
    });

    const providerStatus = Number(response.headers.get('X-Provider-Status'));

    // Without that header the request never reached the provider.
    if (!providerStatus) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || `Provider request failed (HTTP ${response.status}).`);
    }

    if (providerStatus === response.status) {
        return response;
    }

    const hasBody = ![204, 205, 304].includes(providerStatus);
    return new Response(hasBody ? response.body : null, { status: providerStatus, headers: response.headers });
}
