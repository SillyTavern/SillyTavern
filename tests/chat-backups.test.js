import { beforeAll, afterAll, describe, test, expect, jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// chats.js reads these config values at module load. Environment variables take
// precedence over config.yaml, so setting them here lets the module import
// without a config file present. The short throttle interval keeps lodash
// timers from delaying the Jest process while still being long enough that a
// per-user (rather than per-chat) throttle would defer the second chat's backup.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'true';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '10';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '200';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'false';
process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS = '1';

/** @type {import('../src/endpoints/chats.js')} */
let chats;
let workDir;

beforeAll(async () => {
    jest.useFakeTimers({ now: new Date(2026, 0, 2, 12) });
    chats = await import('../src/endpoints/chats.js');
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-backups-'));
});

afterAll(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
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

    test('saving a chat whose backup key is a prefix of another character does not prune the other character backups', async () => {
        const backupsDir = path.join(workDir, 'backups-prefix');
        const chatsDir = path.join(workDir, 'chats-prefix');
        fs.mkdirSync(backupsDir, { recursive: true });
        fs.mkdirSync(chatsDir, { recursive: true });

        const oldAnnBackup = 'chat_ann_20250101-000000.jsonl';
        const annMarieBackup = 'chat_ann_marie_20250101-000000.jsonl';
        const annDigitsBackup = 'chat_ann_20250101_20250101-000000.jsonl';
        const settingsBackup = 'settings_test-user_20250101-000000.json';
        for (const name of [oldAnnBackup, annMarieBackup, annDigitsBackup, settingsBackup]) {
            fs.writeFileSync(path.join(backupsDir, name), '{}');
        }

        await chats.trySaveChat(makeChat('new ann'), path.join(chatsDir, 'ann.jsonl'), false, 'prefix-user', 'Ann', backupsDir);

        const backupFiles = fs.readdirSync(backupsDir);
        expect(backupFiles).not.toContain(oldAnnBackup);
        expect(backupFiles).toContain(annMarieBackup);
        expect(backupFiles).toContain(annDigitsBackup);
        expect(backupFiles).toContain(settingsBackup);
        expect(backupFiles.filter(f => /^chat_ann_\d{8}-\d{6}\.jsonl$/.test(f))).toHaveLength(1);
    });

    test('pre-overwrite snapshots and overlapping character prefixes do not prune each other', async () => {
        const backupsDir = path.join(workDir, 'backups-pre-overwrite');
        const chatsDir = path.join(workDir, 'chats-pre-overwrite');
        fs.mkdirSync(backupsDir, { recursive: true });
        fs.mkdirSync(chatsDir, { recursive: true });

        const oldAnnPreOverwrite = 'chat_pre_overwrite_ann_20250101-000000.jsonl';
        const annMariePreOverwrite = 'chat_pre_overwrite_ann_marie_20250101-000000.jsonl';
        const alicePreOverwrite = 'chat_pre_overwrite_alice_20250101-000000.jsonl';
        for (const name of [oldAnnPreOverwrite, annMariePreOverwrite, alicePreOverwrite]) {
            fs.writeFileSync(path.join(backupsDir, name), '{}');
        }

        const annChatPath = path.join(chatsDir, 'ann.jsonl');
        fs.writeFileSync(annChatPath, JSON.stringify({ user_name: 'User', character_name: 'Ann', chat_metadata: {} }) + '\n');

        await chats.trySaveChat(makeChat('forced ann'), annChatPath, true, 'overwrite-user', 'Ann', backupsDir);
        await chats.trySaveChat(makeChat('pre char'), path.join(chatsDir, 'pre.jsonl'), false, 'overwrite-user', 'pre', backupsDir);

        const backupFiles = fs.readdirSync(backupsDir);
        expect(backupFiles).not.toContain(oldAnnPreOverwrite);
        expect(backupFiles).toContain(annMariePreOverwrite);
        expect(backupFiles).toContain(alicePreOverwrite);
        expect(backupFiles.filter(f => /^chat_pre_overwrite_ann_\d{8}-\d{6}\.jsonl$/.test(f))).toHaveLength(1);
        expect(backupFiles.filter(f => /^chat_pre_\d{8}-\d{6}\.jsonl$/.test(f))).toHaveLength(1);
    });

    test('global maxTotalBackups cap still prunes oldest backups across characters', async () => {
        const backupsDir = path.join(workDir, 'backups-global-cap');
        const chatsDir = path.join(workDir, 'chats-global-cap');
        fs.mkdirSync(backupsDir, { recursive: true });
        fs.mkdirSync(chatsDir, { recursive: true });

        for (let i = 1; i <= 11; i++) {
            const day = String(i).padStart(2, '0');
            fs.writeFileSync(path.join(backupsDir, `chat_other${i}_202501${day}-000000.jsonl`), '{}');
        }
        const settingsBackup = 'settings_global-user_20250101-000000.json';
        fs.writeFileSync(path.join(backupsDir, settingsBackup), '{}');

        await chats.trySaveChat(makeChat('cap check'), path.join(chatsDir, 'cap.jsonl'), false, 'global-user', 'Cap', backupsDir);

        const backupFiles = fs.readdirSync(backupsDir);
        const chatBackups = backupFiles.filter(f => f.startsWith('chat_'));
        expect(chatBackups).toHaveLength(10);
        expect(backupFiles).not.toContain('chat_other1_20250101-000000.jsonl');
        expect(backupFiles).not.toContain('chat_other2_20250102-000000.jsonl');
        expect(backupFiles).toContain('chat_other3_20250103-000000.jsonl');
        expect(backupFiles).toContain(settingsBackup);
    });
});
