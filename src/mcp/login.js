import crypto from 'node:crypto';
import { auth, computeScopeUnion, createPrivateKeyJwtAuth, extractWWWAuthenticateParams, InsufficientScopeError } from '@modelcontextprotocol/client';
import { McpInputError } from './connections.js';
import { createLoginError, McpServerError, serverFetch, toServerError } from './requests.js';

/** @typedef {import('./connections.js').McpHttpConnection} McpHttpConnection */
/** @typedef {import('./connections.js').McpConnectionStore} McpConnectionStore */

const CALLBACK_PATH = '/api/mcp/callback';
const SIGN_IN_TIME = 15 * 60 * 1000;
const REQUEST_TIMEOUT = 30 * 1000;
const PRIVATE_KEY = /^-----BEGIN ([A-Z ]*PRIVATE KEY)-----([\s\S]+)-----END \1-----$/;

/**
 * What the servers asked for when they did not accept a request, by connection.
 * @type {Map<string, {scope?: string, resourceMetadataUrl?: URL}>}
 */
const challenges = new Map();

/**
 * Sign-ins that wait for the user to come back from the website of the login server, by their state.
 * @type {Map<string, {user: string, login: McpLogin, expires: number}>}
 */
const pendingSignIns = new Map();

/**
 * Running renewals of access tokens, by connection. A refresh token often works only once, so there is never more than one.
 * @type {Map<string, Promise<void>>}
 */
const renewals = new Map();

/**
 * Sends a request of the login. It never carries the headers or the key of the connection, since it may go to another server.
 * @param {string|URL} url Address
 * @param {RequestInit} [init] Request options
 * @returns {Promise<Response>} Response
 */
function loginFetch(url, init = {}) {
    // A redirect could pass the client secret or the tokens on to another server
    const redirect = init.method === 'POST' ? 'error' : 'follow';
    return serverFetch(url, { ...init, redirect, signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
}

/**
 * Reads a private key.
 * @param {string} text What the user entered as the client secret
 * @returns {{key: string, algorithm: string}|null} The key, or null if it is a normal secret
 */
function readPrivateKey(text) {
    const [, label, content] = PRIVATE_KEY.exec(text.trim()) ?? [];
    if (!label) {
        return null;
    }
    // The input field of the browser removes the line breaks, so they are added again
    const pem = `-----BEGIN ${label}-----\n${content.replace(/\s+/g, '').replace(/.{64}(?=.)/g, '$&\n')}\n-----END ${label}-----\n`;
    let key;
    try {
        key = crypto.createPrivateKey(pem);
    } catch {
        throw new McpServerError('The private key of this connection cannot be read.');
    }
    const curves = { prime256v1: 'ES256', secp384r1: 'ES384', secp521r1: 'ES512' };
    const algorithms = { rsa: 'RS256', ed25519: 'EdDSA', ec: curves[key.asymmetricKeyDetails?.namedCurve ?? ''] };
    const algorithm = algorithms[key.asymmetricKeyType ?? ''];
    if (!algorithm) {
        throw new McpServerError('This kind of private key is not supported.');
    }
    return { key: String(key.export({ type: 'pkcs8', format: 'pem' })), algorithm };
}

/**
 * The login of one connection, the way the MCP client wants it. Everything that has to stay is kept with the secrets.
 * The names of the members are given by the MCP client.
 */
class McpLogin {
    /** Page the user has to open to sign in */
    authorizationUrl = '';
    /** Without methods nothing is logged, the messages could have tokens in them */
    sdkLogger = {};
    #verifier = '';
    /** @type {import('@modelcontextprotocol/client').OAuthDiscoveryState|undefined} */
    #discovery;

    /**
     * @param {McpConnectionStore} store Connections of the user
     * @param {McpHttpConnection} connection The connection
     * @param {{redirectUrl?: string, state?: string}} [signIn] Where the user comes back to, if the user signs in now
     */
    constructor(store, connection, signIn = {}) {
        this.store = store;
        this.connection = connection;
        const { clientId = '' } = connection.auth;
        const { clientSecret = '', issuer, redirectUrl } = this.#stored;
        const isClient = connection.auth.mode === 'client';
        this.redirectUrl = isClient ? undefined : signIn.redirectUrl ?? redirectUrl ?? `http://localhost${CALLBACK_PATH}`;
        this.state = () => signIn.state ?? '';

        if (isClient) {
            this.prepareTokenRequest = scope => new URLSearchParams({ grant_type: 'client_credentials', ...(scope ? { scope } : {}) });
            const privateKey = readPrivateKey(clientSecret);
            if (privateKey) {
                this.addClientAuthentication = createPrivateKeyJwtAuth({ issuer: clientId, subject: clientId, privateKey: privateKey.key, alg: privateKey.algorithm });
            }
        }
        // Without this method, the MCP client stops instead of replacing the client ID of the user when the login server is another one
        this.saveClientInformation = clientId && issuer ? undefined : client => this.#save(clientId ? { issuer: client.issuer } : { client, redirectUrl: this.redirectUrl });
    }

    get #stored() {
        return this.store.getCredentials(this.connection.id).login;
    }

    /** @param {Partial<import('./connections.js').McpLoginData>} changes Values to store */
    #save(changes) {
        this.store.saveLogin(this.connection, changes);
    }

    get clientMetadata() {
        const { redirectUrl } = this;
        return {
            client_name: 'SillyTavern',
            redirect_uris: redirectUrl ? [redirectUrl] : [],
            grant_types: redirectUrl ? ['authorization_code', 'refresh_token'] : ['client_credentials'],
            response_types: redirectUrl ? ['code'] : [],
            token_endpoint_auth_method: redirectUrl ? 'none' : 'client_secret_basic',
            scope: this.connection.auth.scope || undefined,
        };
    }

    clientInformation() {
        const { clientId } = this.connection.auth;
        const { clientSecret, issuer, client, redirectUrl } = this.#stored;
        if (clientId) {
            const isSecret = clientSecret && !PRIVATE_KEY.test(clientSecret.trim());
            return { client_id: clientId, ...(isSecret ? { client_secret: clientSecret } : {}), issuer };
        }
        // An app only works with the address it was registered with
        return redirectUrl === this.redirectUrl ? client : undefined;
    }

    tokens() {
        return this.#stored.tokens;
    }

    saveTokens(tokens) {
        this.#save({ tokens, redirectUrl: this.redirectUrl });
    }

    redirectToAuthorization(url) {
        if (url.hostname === 'accounts.google.com') {
            // Without this, Google signs the user out after an hour
            url.searchParams.set('access_type', 'offline');
            url.searchParams.set('prompt', 'consent');
        }
        this.authorizationUrl = url.href;
    }

    saveCodeVerifier(verifier) {
        this.#verifier = verifier;
    }

    codeVerifier() {
        return this.#verifier;
    }

    saveDiscoveryState(discovery) {
        this.#discovery = discovery;
    }

    discoveryState() {
        return this.#discovery;
    }

    invalidateCredentials(scope) {
        if (scope === 'all' || scope === 'tokens') {
            this.#save({ tokens: undefined });
        }
        if (scope === 'all' || scope === 'client') {
            this.#save({ client: undefined });
        }
    }
}

/**
 * Gets a new access token without the user.
 * @param {McpConnectionStore} store Connections of the user
 * @param {McpHttpConnection} connection The connection
 */
async function renewToken(store, connection) {
    const credentials = store.getCredentials(connection.id);
    if (connection.auth.mode !== 'client' && !credentials.login.tokens?.refresh_token) {
        throw createLoginError(connection);
    }
    let result;
    try {
        result = await auth(new McpLogin(store, connection), { serverUrl: connection.url, fetchFn: loginFetch, ...challenges.get(connection.id) });
    } catch (error) {
        throw toServerError(error, connection, credentials);
    }
    if (result !== 'AUTHORIZED') {
        throw createLoginError(connection);
    }
}

/**
 * Creates what adds the access token to the requests of a connection, and renews it.
 * @param {McpConnectionStore} store Connections of the user
 * @param {McpHttpConnection} connection The connection
 * @returns {import('@modelcontextprotocol/client').AuthProvider|undefined} Undefined if the connection uses a key
 */
export function createAuthProvider(store, connection) {
    if (connection.auth.mode === 'key') {
        return undefined;
    }
    return {
        token: async () => store.getCredentials(connection.id).login.tokens?.access_token,
        onUnauthorized: async ({ response }) => {
            const { scope, resourceMetadataUrl } = extractWWWAuthenticateParams(response);
            challenges.set(connection.id, { scope, resourceMetadataUrl });
            if (!renewals.has(connection.id)) {
                renewals.set(connection.id, renewToken(store, connection).finally(() => renewals.delete(connection.id)));
            }
            await renewals.get(connection.id);
        },
    };
}

/**
 * Remembers that a tool needs more rights than the user gave so far, for the next sign-in.
 * @param {McpConnectionStore} store Connections of the user
 * @param {string} id Id of the connection
 * @param {any} error Error of the request
 */
export function rememberMissingRights(store, id, error) {
    if (error instanceof InsufficientScopeError) {
        const { tokens } = store.getCredentials(id).login;
        challenges.set(id, { scope: computeScopeUnion(tokens?.scope, error.requiredScope), resourceMetadataUrl: error.resourceMetadataUrl });
    }
}

/**
 * Gets the address the user comes back to after signing in.
 * Login servers only accept https or the own computer. For anything else, the user has to copy the address from the browser.
 * @param {string|undefined} origin Origin under which the user opened SillyTavern
 * @returns {{redirectUrl: string, isReachable: boolean}} The address, and whether the browser of the user can open it
 */
export function getRedirectUrl(origin) {
    if (!origin || !URL.canParse(origin)) {
        return { redirectUrl: '', isReachable: false };
    }
    const url = new URL(origin);
    const isReachable = url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const base = isReachable ? url.origin : `http://localhost:${url.port || 80}`;
    return { redirectUrl: base + CALLBACK_PATH, isReachable };
}

/**
 * Starts to sign in to a server.
 * @param {McpConnectionStore} store Connections of the user
 * @param {string} id Id of the connection
 * @param {string} user Handle of the user
 * @param {string|undefined} origin Origin under which the user opened SillyTavern
 * @returns {Promise<{url: string, needsAddress: boolean}>} Page to open, and whether the user has to copy the address it leads to
 */
export async function startSignIn(store, id, user, origin) {
    const connection = store.get(id);
    const { redirectUrl, isReachable } = getRedirectUrl(origin);
    if (connection.type !== 'http' || connection.auth.mode !== 'auto' || !redirectUrl) {
        throw new McpInputError('This connection has no sign-in.');
    }

    const state = crypto.randomBytes(32).toString('base64url');
    const login = new McpLogin(store, connection, { redirectUrl, state });
    try {
        await auth(login, { serverUrl: connection.url, fetchFn: loginFetch, forceReauthorization: true, ...challenges.get(id) });
    } catch (error) {
        const server = login.discoveryState()?.authorizationServerMetadata;
        if (server && !server.registration_endpoint && !connection.auth.clientId) {
            throw new McpServerError(`This server only accepts apps it knows. Use a key from its website, or create an OAuth app there with the redirect address ${redirectUrl} and enter its client ID and secret in this connection.`, { needsLogin: true });
        }
        throw toServerError(error, connection, store.getCredentials(id));
    }
    if (!/^https?:\/\//.test(login.authorizationUrl)) {
        throw new McpServerError('The server gave no valid page to sign in.');
    }

    const now = Date.now();
    pendingSignIns.forEach((signIn, key) => signIn.expires < now && pendingSignIns.delete(key));
    pendingSignIns.set(state, { user, login, expires: now + SIGN_IN_TIME });
    return { url: login.authorizationUrl, needsAddress: !isReachable };
}

/**
 * Finishes a sign-in with what the login server added to the address.
 * @param {string} user Handle of the user
 * @param {URLSearchParams} result Query of the address
 * @returns {Promise<string>} Id of the connection
 */
export async function finishSignIn(user, result) {
    const state = result.get('state') ?? '';
    const signIn = pendingSignIns.get(state);
    if (!signIn || signIn.user !== user || signIn.expires < Date.now()) {
        throw new McpInputError('This sign-in is not valid anymore. Start it again in SillyTavern.');
    }
    pendingSignIns.delete(state);

    const { store, connection } = signIn.login;
    const code = result.get('code');
    if (!code) {
        const reason = result.get('error_description') || result.get('error') || 'the server gave no reason';
        throw new McpServerError(`You were not signed in: ${reason.slice(0, 200)}`);
    }
    try {
        await auth(signIn.login, { serverUrl: connection.url, authorizationCode: code, iss: result.get('iss') ?? undefined, fetchFn: loginFetch });
    } catch (error) {
        throw toServerError(error, connection, store.getCredentials(connection.id));
    }
    challenges.delete(connection.id);
    return connection.id;
}
