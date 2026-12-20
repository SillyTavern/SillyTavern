import path from 'node:path';
import express from 'express';
import { LocalDecisionModel, LocalModelError } from '../local-decision-model.js';
import { requireAdminMiddleware } from '../users.js';

/**
 * The decision model that runs on this computer. It is shared by all users, so only an admin can download or delete it.
 */
export const router = express.Router();

/** @type {LocalDecisionModel|null} */
let localModel = null;
const getLocalModel = () => localModel ??= new LocalDecisionModel(path.join(globalThis.DATA_ROOT, '_cache', 'local-decision-model'));

/**
 * @param {(request: express.Request, response: express.Response) => Promise<any>} handler Route
 * @returns {express.RequestHandler} Route that answers with the problem, if there is one
 */
const route = handler => async (request, response) => {
    try {
        await handler(request, response);
    } catch (error) {
        if (response.headersSent || response.destroyed) return;
        if (error instanceof LocalModelError) return response.status(error.status).json({ error: error.message });
        console.error('Local decision model:', error);
        return response.status(500).json({ error: 'The local model failed. Check the server console for details.' });
    }
};

/** @param {express.Request} request */
const getStatus = async request => ({ ...await getLocalModel().getStatus(), canManage: !!request.user.profile.admin });

router.post('/status', route(async (request, response) => response.json(await getStatus(request))));

// Answers at once. The status tells how far the download is.
router.post('/install', requireAdminMiddleware, route(async (request, response) => {
    const { supported } = await getLocalModel().getStatus();
    if (!supported) throw new LocalModelError('The local model is not supported on this system.', 400);
    getLocalModel().install().catch(error => console.error('Local decision model:', error));
    return response.json(await getStatus(request));
}));

router.post('/remove', requireAdminMiddleware, route(async (request, response) => {
    await getLocalModel().remove();
    return response.json(await getStatus(request));
}));

router.post('/ask', route(async (request, response) => {
    const { request: body, useGpu } = request.body ?? {};
    if (!body || typeof body !== 'object' || !body.questions) {
        throw new LocalModelError('questions are missing.', 400);
    }
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    const { status, text } = await getLocalModel().ask(body, controller.signal, { useGpu: useGpu !== false });
    return response.status(status).type('application/json').send(text);
}));
