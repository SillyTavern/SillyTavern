import express from 'express';
import _ from 'lodash';
import { APP_FRAME, createAppPolicy } from '../mcp/app-frame.js';
import { McpCall } from '../mcp/calls.js';
import { McpConnectionStore, McpInputError } from '../mcp/connections.js';
import { finishSignIn, getRedirectUrl, signOut, startSignIn } from '../mcp/login.js';
import { McpServerError } from '../mcp/requests.js';
import { McpSessions } from '../mcp/sessions.js';
import { getConfigValue } from '../util.js';

export const router = express.Router();

const allowLocalPrograms = !!getConfigValue('mcp.allowLocalPrograms', false, 'boolean');

/**
 * Whether a user can let SillyTavern start programs on the computer it runs on.
 * @param {import('express').Request} request Request of the user
 * @returns {boolean} Whether local programs are allowed
 */
function canUseLocalPrograms(request) {
    return allowLocalPrograms && !!request.user.profile.admin;
}

/**
 * Checks that a connection can be used by the user.
 * @param {import('express').Request} request Request of the user
 * @param {{type: string}} connection The connection
 */
function checkAllowed(request, connection) {
    if (connection.type === 'stdio' && !canUseLocalPrograms(request)) {
        throw new McpInputError('Local programs are turned off. An admin can allow them with mcp.allowLocalPrograms in config.yaml.');
    }
}

/**
 * Creates a route handler that answers problems with a message for the user.
 * @param {(context: {request: import('express').Request, response: import('express').Response, store: McpConnectionStore, sessions: McpSessions}) => Promise<any>} action What the route does, returns the answer
 * @returns {import('express').RequestHandler} Route handler
 */
function handle(action) {
    return async (request, response) => {
        try {
            const store = new McpConnectionStore(request.user.directories);
            const sessions = new McpSessions(request.user.profile.handle, store);
            const result = await action({ request, response, store, sessions });
            return response.headersSent || response.destroyed ? undefined : response.json(result);
        } catch (error) {
            if (response.destroyed) {
                return;
            }
            if (error instanceof McpInputError) {
                return response.status(400).json({ error: error.message });
            }
            if (error instanceof McpServerError) {
                console.warn('MCP server problem:', error.message);
                // Not passed on as 401, that would look like the user is logged out of SillyTavern.
                return response.status(502).json({ error: error.message, needsLogin: error.needsLogin });
            }
            console.error('MCP request failed:', error);
            return response.status(500).json({ error: 'Something went wrong. The server console has the details.' });
        }
    };
}

/**
 * Waits for the result of a call, or for a question to the user.
 * @param {McpCall} call The call
 * @param {import('express').Response} response Response to the browser
 * @returns {Promise<object>} Result or question
 */
function continueCall(call, response) {
    // Stop closes the request of the browser, which cancels the call on the server.
    response.once('close', () => response.writableFinished || call.cancel());
    return call.next();
}

router.post('/list', handle(async ({ request, store }) => ({
    localPrograms: canUseLocalPrograms(request),
    redirectUrl: getRedirectUrl(request.headers.origin).redirectUrl,
    connections: store.list().map(connection => store.describe(connection)),
})));

router.post('/save', handle(async ({ request, store, sessions }) => {
    checkAllowed(request, request.body);
    const connection = store.save(request.body);
    await sessions.close(connection.id);
    return store.describe(connection);
}));

router.post('/delete', handle(async ({ request, store, sessions }) => {
    store.delete(request.body.id);
    await sessions.close(request.body.id);
    return {};
}));

router.post('/disconnect', handle(async ({ request, sessions }) => {
    await sessions.close(request.body.id);
    return {};
}));

router.post('/tools', handle(async ({ request, store, sessions }) => {
    checkAllowed(request, store.get(request.body.id));
    return { tools: await sessions.listTools(request.body.id) };
}));

router.post('/icon', handle(async ({ request, sessions }) => ({ icon: await sessions.getIcon(request.body.id) })));

router.post('/resource', handle(async ({ request, store, sessions }) => {
    const { id, target, uri } = request.body;
    checkAllowed(request, store.getForTarget(id, target));
    if (typeof uri !== 'string' || !uri) {
        throw new McpInputError('The address of the resource is missing.');
    }
    return sessions.readResource(id, uri);
}));

// The frame for a page of a server. The page itself comes from the browser, see app-frame.js
router.get('/app-frame', (request, response) => {
    let declared = null;
    try {
        declared = JSON.parse(String(request.query.csp));
    } catch {
        // Nothing is allowed then
    }
    const policy = createAppPolicy(declared, { hostname: request.hostname, port: String(request.socket.localPort) });
    response.set({ 'Content-Security-Policy': policy, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).type('html').send(APP_FRAME);
});

router.post('/call', handle(async ({ request, response, store, sessions }) => {
    const { id, target, name, args } = request.body;
    checkAllowed(request, store.getForTarget(id, target));
    if (typeof name !== 'string' || !name) {
        throw new McpInputError('The name of the tool is missing.');
    }
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
        throw new McpInputError('The arguments must be an object.');
    }

    const call = new McpCall(request.user.profile.handle, context => sessions.callTool(id, name, args ?? {}, context));
    return continueCall(call, response);
}));

// The user answered a question of a tool
router.post('/call/answer', handle(async ({ request, response }) => {
    const { callId, action, content } = request.body;
    if (!['accept', 'decline'].includes(action)) {
        throw new McpInputError('This kind of answer is not known.');
    }
    const call = McpCall.get(request.user.profile.handle, callId);
    call.answer(action === 'accept' ? { action, content: content ?? {} } : { action });
    return continueCall(call, response);
}));

// The user stopped the reply while a question was open
router.post('/call/cancel', handle(async ({ request }) => {
    McpCall.get(request.user.profile.handle, request.body.callId).cancel();
    return {};
}));

router.post('/sign-in', handle(async ({ request, store }) => startSignIn(store, request.body.id, request.user.profile.handle, request.headers.origin)));

// For browsers that cannot open the page the login server leads to. The user copies its address instead.
router.post('/sign-in/finish', handle(async ({ request, sessions }) => {
    const { address } = request.body;
    if (typeof address !== 'string' || !URL.canParse(address)) {
        throw new McpInputError('Copy the full address from the browser.');
    }
    const id = await finishSignIn(request.user.profile.handle, new URL(address).searchParams);
    await sessions.close(id);
    return { id };
}));

router.post('/sign-out', handle(async ({ request, store, sessions }) => {
    const connection = store.get(request.body.id);
    if (connection.type === 'http') {
        signOut(store, connection);
    }
    await sessions.close(connection.id);
    return store.describe(connection);
}));

// The login server sends the browser of the user here. The state in the address proves that the user started the sign-in.
router.get('/callback', async (request, response) => {
    let id = '';
    let message = 'You are signed in. You can close this window.';
    try {
        const user = request.user.profile.handle;
        id = await finishSignIn(user, new URLSearchParams(request.url.split('?')[1]));
        await new McpSessions(user, new McpConnectionStore(request.user.directories)).close(id);
    } catch (error) {
        const isKnown = error instanceof McpInputError || error instanceof McpServerError;
        message = isKnown ? error.message : 'Something went wrong. The server console has the details.';
        isKnown || console.error('MCP sign-in failed:', error);
    }
    const script = id ? `<script>new BroadcastChannel('mcp-sign-in').postMessage(${JSON.stringify(id).replaceAll('<', '\\u003c')}); window.close();</script>` : '';
    response.status(id ? 200 : 400).set('Cache-Control', 'no-store').send(`<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>SillyTavern</title>
<body style="font-family: sans-serif; padding: 2em; text-align: center">
<p>${_.escape(message)}</p>
${script}
</html>`);
});
