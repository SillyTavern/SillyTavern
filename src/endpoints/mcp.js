import express from 'express';
import { McpConnectionStore, McpInputError } from '../mcp/connections.js';
import { McpServerError, McpSessions } from '../mcp/sessions.js';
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
        throw new McpInputError('Local programs are disabled. They require an admin account and mcp.allowLocalPrograms in config.yaml.');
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
            return response.status(500).json({ error: 'Something went wrong. See the server console for details.' });
        }
    };
}

router.post('/list', handle(async ({ request, store }) => ({
    localPrograms: canUseLocalPrograms(request),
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

router.post('/call', handle(async ({ request, response, store, sessions }) => {
    const { id, target, name, args } = request.body;
    checkAllowed(request, store.getForTarget(id, target));
    if (typeof name !== 'string' || !name) {
        throw new McpInputError('The name of the tool is missing.');
    }
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
        throw new McpInputError('The arguments must be an object.');
    }

    // Stop closes the request of the browser, which cancels the call on the server.
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    return sessions.callTool(id, name, args ?? {}, controller.signal);
}));
