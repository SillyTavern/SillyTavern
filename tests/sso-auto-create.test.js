import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { setConfigFilePath } from '../src/util.js';

const TRUSTED_IP = '127.0.0.1';
const UNTRUSTED_IP = '203.0.113.7';
const PASSWORD = 'synthetic-password';

// The first sign-in also creates the data directories and copies the content index.
jest.setTimeout(30000);

let rootDir;
let users;
let storage;

/**
 * Builds a request the way Express hands it to the auto-login middleware.
 * @param {string} remoteUser Value of the SSO user header
 * @param {string} [ip] Address of the client
 * @returns {object} Fake Express request
 */
function ssoRequest(remoteUser, ip = TRUSTED_IP) {
    return {
        session: {},
        query: {},
        headers: { 'remote-user': remoteUser },
        socket: { remoteAddress: ip },
        get(name) {
            return this.headers[name.toLowerCase()];
        },
    };
}

/**
 * Reads a stored account.
 * @param {string} handle User handle
 * @returns {Promise<object|undefined>} Stored account
 */
function readAccount(handle) {
    return storage.getItem(users.toKey(handle));
}

beforeAll(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-sso-auto-create-'));
    const configPath = path.join(rootDir, 'config.yaml');
    fs.writeFileSync(configPath, [
        'enableUserAccounts: true',
        'sso:',
        '  autheliaAuth: true',
        '  autoCreateUser: true',
        '  trustedProxies:',
        `    - ${TRUSTED_IP}`,
        '',
    ].join('\n'));
    setConfigFilePath(configPath);
    global.DATA_ROOT = rootDir;

    users = await import('../src/users.js');
    storage = (await import('node-persist')).default;
    await users.initUserStorage(rootDir);

    // A second password-protected account, so the password-less single user login does not answer first.
    const salt = users.getPasswordSalt();
    await storage.setItem(users.toKey('alice'), {
        handle: 'alice',
        name: 'Alice',
        created: Date.now(),
        password: users.getPasswordHash(PASSWORD, salt),
        salt,
        admin: false,
        enabled: true,
    });
}, 60000);

afterAll(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('sso.autoCreateUser', () => {
    test('creates an account for an unknown SSO user and signs them in', async () => {
        const request = ssoRequest('Bob');

        expect(await users.tryAutoLogin(request, false)).toBe(true);

        const account = await readAccount('bob');
        expect(account).toMatchObject({ handle: 'bob', name: 'Bob', admin: false, enabled: true });
        expect(account.password).not.toBe('');
        expect(request.session.handle).toBe('bob');
        expect(request.session.version).toBe(users.getAccountVersion(account));
        expect(request.session.touch).toEqual(expect.any(Number));
    });

    test('reuses the account on the next sign-in', async () => {
        const created = (await readAccount('bob')).created;
        const request = ssoRequest('bob');

        expect(await users.tryAutoLogin(request, false)).toBe(true);

        expect((await readAccount('bob')).created).toBe(created);
        expect(request.session.handle).toBe('bob');
    });

    test('never replaces an account that an administrator disabled', async () => {
        const salt = users.getPasswordSalt();
        const disabled = {
            handle: 'carol',
            name: 'Carol',
            created: Date.now(),
            password: users.getPasswordHash(PASSWORD, salt),
            salt,
            admin: false,
            enabled: false,
        };
        await storage.setItem(users.toKey('carol'), disabled);
        const request = ssoRequest('carol');

        expect(await users.tryAutoLogin(request, false)).toBe(false);

        expect(await readAccount('carol')).toEqual(disabled);
        expect(request.session.handle).toBeUndefined();
    });

    test('refuses a username that is not a valid handle', async () => {
        const warned = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const request = ssoRequest('../../evil');

        expect(await users.tryAutoLogin(request, false)).toBe(false);

        expect(await readAccount('../../evil')).toBeUndefined();
        expect(fs.existsSync(path.join(rootDir, '..', 'evil'))).toBe(false);
        expect(warned).toHaveBeenCalled();
    });

    test('ignores the header from an address that is not a trusted proxy', async () => {
        const request = ssoRequest('dave', UNTRUSTED_IP);

        expect(await users.tryAutoLogin(request, false)).toBe(false);

        expect(await readAccount('dave')).toBeUndefined();
    });
});
