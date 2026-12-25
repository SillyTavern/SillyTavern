import express from 'express';
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { forwardRouteRejections, routeErrorMiddleware } from '../src/middleware/routeErrors.js';

describe('route error handling', () => {
    let server;
    let base;

    beforeAll(async () => {
        jest.spyOn(console, 'error').mockImplementation(() => { });
        jest.spyOn(console, 'warn').mockImplementation(() => { });
        forwardRouteRejections();

        const router = express.Router();
        router.get('/async-throw', async () => {
            throw new Error('async');
        });
        router.get('/after-await', async () => {
            await Promise.resolve();
            throw new Error('later');
        });
        router.get('/sync-throw', () => {
            throw new Error('sync');
        });
        router.get('/with-status', async () => {
            throw Object.assign(new Error('bad input'), { status: 400 });
        });
        router.get('/after-send', async (_, response) => {
            response.send('sent');
            throw new Error('too late');
        });
        router.get('/ok', async (_, response) => response.send('fine'));

        const app = express();
        app.use('/api', router);
        app.use(routeErrorMiddleware);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        base = `http://127.0.0.1:${server.address().port}/api`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        jest.restoreAllMocks();
    });

    test.each([
        ['/async-throw', 500, 'Internal Server Error'],
        ['/after-await', 500, 'Internal Server Error'],
        ['/sync-throw', 500, 'Internal Server Error'],
        ['/with-status', 400, 'Bad Request'],
    ])('%s is answered with %i', async (route, status, body) => {
        const response = await fetch(base + route);
        expect(response.status).toBe(status);
        // The answer is the plain status text, without details of the error
        expect(await response.text()).toBe(body);
    });

    test('a handler that fails after answering keeps its answer', async () => {
        const response = await fetch(`${base}/after-send`);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('sent');
    });

    test('other routes are not affected', async () => {
        const response = await fetch(`${base}/ok`);
        expect(await response.text()).toBe('fine');
    });
});
