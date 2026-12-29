import crypto from 'node:crypto';
import http from 'node:http';

/*
 * A small OAuth login server for the tests of MCP connections. It signs in everyone who opens its page.
 */

/**
 * Creates a login server.
 * @returns {http.Server & {login: ReturnType<typeof createLogin>}} Server
 */
export function createLoginServer() {
    const login = createLogin();
    const server = http.createServer(async (request, response) => {
        let body = '';
        for await (const chunk of request) body += chunk;
        const url = new URL(request.url, `http://${request.headers.host}`);
        login.requests.push({ path: url.pathname, body, headers: request.headers });
        const json = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));

        if (url.pathname === '/.well-known/oauth-authorization-server') return json(200, login.getMetadata(url.origin));
        if (url.pathname === '/register') return json(201, login.register(JSON.parse(body)));
        if (url.pathname === '/authorize') return response.writeHead(302, { Location: login.authorize(url.searchParams) }).end();
        if (url.pathname === '/token' && login.redirectTokensTo) return response.writeHead(307, { Location: login.redirectTokensTo }).end();
        if (url.pathname === '/token') {
            await login.waitBeforeToken;
            const tokens = login.createTokens(new URLSearchParams(body), request.headers.authorization, url.origin);
            return tokens ? json(200, tokens) : json(400, { error: 'invalid_grant' });
        }
        return json(404, {});
    });
    return Object.assign(server, { login });
}

function createLogin() {
    const codes = new Map();
    const login = {
        /** Apps by their client ID */
        apps: new Map(),
        /** Rights by access token */
        accessTokens: new Map(),
        refreshTokens: new Map(),
        requests: [],
        canRegister: true,
        /** What the user did not want, instead of signing in */
        declined: '',
        redirectTokensTo: '',
        /** What has to happen before the next tokens are given */
        waitBeforeToken: null,
        /** Page to sign in, if it is not on this server */
        signInPage: '',

        reset() {
            [login.apps, login.accessTokens, login.refreshTokens, codes].forEach(x => x.clear());
            login.requests.length = 0;
            Object.assign(login, { canRegister: true, declined: '', redirectTokensTo: '', waitBeforeToken: null, signInPage: '' });
        },

        getMetadata: origin => ({
            issuer: origin,
            authorization_endpoint: login.signInPage || `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            ...(login.canRegister ? { registration_endpoint: `${origin}/register` } : {}),
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'private_key_jwt'],
        }),

        register(details) {
            const app = { ...details, client_id: crypto.randomUUID() };
            login.apps.set(app.client_id, app);
            return app;
        },

        authorize(query) {
            const app = login.apps.get(query.get('client_id'));
            const target = new URL(query.get('redirect_uri'));
            if (!app?.redirect_uris.includes(target.href)) return '/unknown-app';
            target.searchParams.set('state', query.get('state'));
            if (login.declined) {
                target.searchParams.set('error', 'access_denied');
                target.searchParams.set('error_description', login.declined);
                return target.href;
            }
            const code = crypto.randomUUID();
            codes.set(code, { app, challenge: query.get('code_challenge'), scope: query.get('scope') ?? '' });
            target.searchParams.set('code', code);
            return target.href;
        },

        createTokens(form, authorization, origin) {
            const [id, secret] = authorization ? Buffer.from(authorization.slice(6), 'base64').toString().split(':').map(decodeURIComponent) : [form.get('client_id'), ''];
            const grant = form.get('grant_type');

            if (grant === 'client_credentials') {
                const app = [...login.apps.values()].find(x => x.client_secret ? x.client_id === id && x.client_secret === secret : isSignedBy(form.get('client_assertion'), x, origin));
                return app ? login.grant(app, form.get('scope') ?? '') : null;
            }
            const app = login.apps.get(id);
            if (!app || (app.client_secret ?? '') !== secret) return null;
            if (grant === 'refresh_token') {
                // Every refresh token works only once
                const scope = login.refreshTokens.get(form.get('refresh_token'));
                login.refreshTokens.delete(form.get('refresh_token'));
                return scope === undefined ? null : login.grant(app, scope);
            }
            const code = codes.get(form.get('code'));
            codes.delete(form.get('code'));
            const isProven = code?.challenge === crypto.createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
            return isProven && code.app === app ? login.grant(app, code.scope) : null;
        },

        grant(app, scope) {
            const tokens = { access_token: `access-${crypto.randomUUID()}`, refresh_token: `refresh-${crypto.randomUUID()}`, token_type: 'Bearer', expires_in: 3600, scope };
            login.accessTokens.set(tokens.access_token, scope.split(' '));
            login.refreshTokens.set(tokens.refresh_token, scope);
            return tokens;
        },
    };
    return login;
}

/**
 * Checks the signed proof an app sends instead of a secret.
 * @param {string|null} assertion The proof
 * @param {{client_id: string, public_key?: crypto.KeyObject}} app The app
 * @param {string} issuer Address of the login server
 * @returns {boolean} Whether the app signed it for this server
 */
function isSignedBy(assertion, app, issuer) {
    if (!assertion || !app.public_key) return false;
    const [header, payload, signature] = assertion.split('.');
    const { iss, aud } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return iss === app.client_id && String(aud).startsWith(issuer)
        && crypto.verify('sha256', Buffer.from(`${header}.${payload}`), { key: app.public_key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
}
