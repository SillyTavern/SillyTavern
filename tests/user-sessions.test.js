import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import cookieSession from 'cookie-session';
import { setConfigFilePath } from '../src/util.js';

const TIMEOUT_SECONDS = 60;
const PASSWORD = 'synthetic-password';

let server;
let baseUrl;
let rootDir;
let users;
let storage;

/**
 * Minimal cookie jar standing in for one browser.
 */
class Device {
    cookies = new Map();

    async request(route, { method = 'GET', body } = {}) {
        const response = await fetch(`${baseUrl}${route}`, {
            method,
            redirect: 'manual',
            headers: {
                'Content-Type': 'application/json',
                Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        for (const header of response.headers.getSetCookie()) {
            const [pair] = header.split(';');
            const [name, value] = pair.split('=');
            if (value) {
                this.cookies.set(name, value);
            } else {
                this.cookies.delete(name);
            }
        }
        return response;
    }

    login() {
        return this.request('/api/users/login', { method: 'POST', body: { handle: 'alice', password: PASSWORD } });
    }
}

beforeAll(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-user-sessions-'));
    const configPath = path.join(rootDir, 'config.yaml');
    fs.writeFileSync(configPath, `enableUserAccounts: true\nsessionTimeout: ${TIMEOUT_SECONDS}\n`);
    setConfigFilePath(configPath);
    global.DATA_ROOT = rootDir;

    users = await import('../src/users.js');
    storage = (await import('node-persist')).default;
    const { router: publicRouter } = await import('../src/endpoints/users-public.js');
    const { router: privateRouter } = await import('../src/endpoints/users-private.js');

    await users.initUserStorage(rootDir);
    const salt = users.getPasswordSalt();
    await storage.setItem(users.toKey('alice'), {
        handle: 'alice',
        name: 'Alice',
        created: Date.now(),
        password: users.getPasswordHash(PASSWORD, salt),
        salt,
        enabled: true,
        admin: false,
    });

    const app = express();
    app.use(express.json());
    app.use(cookieSession({ name: 'session', secret: 'synthetic-secret', maxAge: users.getSessionCookieAge() }));
    app.use(users.setUserDataMiddleware);
    app.use('/api/users', publicRouter);
    app.use(users.requireLoginMiddleware);
    app.get('/', (request, response) => response.send(request.user.profile.handle));
    app.get('/whoami', (request, response) => response.send(request.user.profile.handle));
    app.use('/api/users', privateRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
}, 60000);

afterAll(async () => {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    fs.rmSync(rootDir, { recursive: true, force: true });
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('getAccountVersion', () => {
    const user = { handle: 'alice', password: 'hash', salt: 'salt' };
    const previousVersion = crypto.createHash('shake256', { outputLength: 8 })
        .update(JSON.stringify([user.handle, user.password, user.salt]))
        .digest('hex');

    test('keeps the previous version while the session counter is absent or zero', () => {
        expect(users.getAccountVersion(user)).toBe(previousVersion);
        expect(users.getAccountVersion({ ...user, sessionEpoch: 0 })).toBe(previousVersion);
    });

    test('changes when all sessions are ended', () => {
        const updated = { ...user };
        users.endAllUserSessions(updated);
        expect(updated.sessionEpoch).toBe(1);
        expect(users.getAccountVersion(updated)).not.toBe(previousVersion);
    });
});

describe('isSessionExpired', () => {
    const now = 1_000_000;

    test('never expires when the timeout is not limited', () => {
        expect(users.isSessionExpired({}, 0, now)).toBe(false);
        expect(users.isSessionExpired({ touch: 1 }, 0, now)).toBe(false);
    });

    test('expires after the timeout since the last refresh', () => {
        expect(users.isSessionExpired({ touch: now - 5000 }, 10000, now)).toBe(false);
        expect(users.isSessionExpired({ touch: now - 10001 }, 10000, now)).toBe(true);
    });

    test('treats a session without a refresh time as expired', () => {
        expect(users.isSessionExpired({}, 10000, now)).toBe(true);
        expect(users.isSessionExpired({ touch: null }, 10000, now)).toBe(true);
    });
});

describe('sessions', () => {
    test('logout ends the user\'s sessions on all devices', async () => {
        const laptop = new Device();
        const phone = new Device();
        expect((await laptop.login()).status).toBe(200);
        expect((await phone.login()).status).toBe(200);
        expect((await laptop.request('/whoami')).status).toBe(200);
        expect((await phone.request('/whoami')).status).toBe(200);

        expect((await laptop.request('/api/users/logout', { method: 'POST' })).status).toBe(204);

        expect((await phone.request('/whoami')).status).toBe(403);
        expect((await laptop.request('/whoami')).status).toBe(403);

        // Logging in again works on any device
        expect((await phone.login()).status).toBe(200);
        expect((await phone.request('/whoami')).status).toBe(200);
    });

    test('sessionTimeout is enforced by the server and slides with each refresh', async () => {
        const device = new Device();
        const start = Date.now();
        expect((await device.login()).status).toBe(200);
        const loggedIn = new Map(device.cookies);

        const clock = jest.spyOn(Date, 'now');
        clock.mockReturnValue(start + (TIMEOUT_SECONDS - 10) * 1000);
        expect((await device.request('/')).status).toBe(200);

        // The page load refreshed the session, so it outlives the original timeout
        clock.mockReturnValue(start + (TIMEOUT_SECONDS + 20) * 1000);
        expect((await device.request('/whoami')).status).toBe(200);

        // Reusing the cookie from before the refresh is rejected even though the client sent it
        const stale = new Device();
        stale.cookies = loggedIn;
        expect((await stale.request('/whoami')).status).toBe(403);

        clock.mockReturnValue(start + (2 * TIMEOUT_SECONDS + 1) * 1000);
        expect((await device.request('/whoami')).status).toBe(403);
    });
});
