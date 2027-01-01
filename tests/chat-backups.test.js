import { beforeAll, afterAll, describe, test, expect, jest } from '@jest/globals';
import { setImmediate } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// chats.js reads these config values at module load. Environment variables take
// precedence over config.yaml, so setting them here lets the module import
// without a config file present. The short throttle interval keeps lodash
// timers from delaying the Jest process while still being long enough that a
// per-user (rather than per-chat) throttle would defer the second chat's backup.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'true';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '200';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'false';
process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS = '1';

/** @type {import('../src/endpoints/chats.js')} */
let chats;
let workDir;

beforeAll(async () => {
    chats = await import('../src/endpoints/chats.js');
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-backups-'));
});

afterAll(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
});

/**
 * Builds a minimal chat array like the client sends it.
 * @param {string} message Message text
 * @returns {object[]} Chat array
 */
function makeChat(message) {
    return [
        { user_name: 'User', character_name: 'Char', chat_metadata: {} },
        { name: 'Char', is_user: false, mes: message },
    ];
}

describe('getBackupKey', () => {
    test('keeps plain ASCII names unchanged', () => {
        expect(chats.getBackupKey('Seraphina')).toBe('seraphina');
        expect(chats.getBackupKey('Some Test')).toBe('some_test');
    });

    test('produces distinct stable keys for names that sanitize identically', () => {
        const keyA = chats.getBackupKey('雷电将军');
        const keyB = chats.getBackupKey('测试角色');

        expect(keyA).not.toBe(keyB);
        expect(chats.getBackupKey('雷电将军')).toBe(keyA);
    });
});

describe('chat backups', () => {
    test('lists only backups in directory order with at most four simultaneous reads', async () => {
        const { router } = await import('../src/endpoints/backups.js');
        const backups = path.join(workDir, 'listing');
        fs.mkdirSync(backups);
        const files = Array.from({ length: 11 }, (_, i) => 'chat_' + i + '.jsonl');
        for (const name of [...files, 'other.jsonl', 'chat_ignore.json']) {
            fs.writeFileSync(path.join(backups, name), makeChat(name).map(row => JSON.stringify(row)).join('\n'));
        }
        const ordered = fs.readdirSync(backups).filter(name => files.includes(name));
        const expected = await Promise.all(ordered.map(name => chats.getChatInfo(path.join(backups, name))));
        const stat = fs.promises.stat;
        let active = 0;
        let peak = 0;
        const spy = jest.spyOn(fs.promises, 'stat').mockImplementation(async file => {
            peak = Math.max(peak, ++active);
            await setImmediate();
            active--;
            return stat(file);
        });
        try {
            const request = { method: 'POST', url: '/chat/get', user: { directories: { backups } } };
            const result = await new Promise((resolve, reject) => {
                Reflect.apply(router, null, [request, { json: resolve, sendStatus: reject }, reject]);
            });
            expect(result).toEqual(expected);
            expect(peak).toBeGreaterThan(1);
            expect(peak).toBeLessThanOrEqual(4);
        } finally {
            spy.mockRestore();
        }
    });

    test('chats with equal-length CJK names get independent backups and quotas', async () => {
        const backupsDir = path.join(workDir, 'backups');
        const chatsDir = path.join(workDir, 'chats');
        fs.mkdirSync(backupsDir, { recursive: true });
        fs.mkdirSync(chatsDir, { recursive: true });

        // numberOfBackups is 1: with a shared backup key, the second chat's
        // backup would evict the first; with a shared throttle, it would not be
        // written at the leading edge at all
        await chats.trySaveChat(makeChat('first'), path.join(chatsDir, 'a.jsonl'), true, 'test-user', '雷电将军', backupsDir);
        await chats.trySaveChat(makeChat('second'), path.join(chatsDir, 'b.jsonl'), true, 'test-user', '测试角色', backupsDir);

        const backupFiles = fs.readdirSync(backupsDir);
        expect(backupFiles).toHaveLength(2);

        const keyA = chats.getBackupKey('雷电将军');
        const keyB = chats.getBackupKey('测试角色');
        expect(backupFiles.some(f => f.startsWith(`chat_${keyA}_`))).toBe(true);
        expect(backupFiles.some(f => f.startsWith(`chat_${keyB}_`))).toBe(true);
    });
});
