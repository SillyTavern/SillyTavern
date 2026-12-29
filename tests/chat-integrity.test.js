import { beforeAll, beforeEach, afterEach, describe, test, expect, jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// chats.js reads these config values at module load. Environment variables take
// precedence over config.yaml, so setting them here lets the module import
// without a config file present. The throttle interval is zeroed so lodash
// throttle timers don't keep the Jest process alive.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

/** @type {import('../src/endpoints/chats.js')} */
let chats;

beforeAll(async () => {
    chats = await import('../src/endpoints/chats.js');
});

const BOM = String.fromCharCode(0xFEFF);
const SLUG = '1e6905db-bab6-4901-913b-06d18cab5a8f';
const OTHER_SLUG = 'f1c1d103-464a-418a-a643-f9dab81589b9';

/**
 * Builds a chat array like the client sends it.
 * @param {string|null} slug Integrity slug for the header, or null for none
 * @returns {object[]} Chat array
 */
function makeChat(slug, saveSequence) {
    const metadata = slug ? { integrity: slug } : {};
    if (saveSequence !== undefined) {
        metadata.save_sequence = saveSequence;
    }
    return [
        { user_name: 'User', character_name: 'Char', chat_metadata: metadata },
        { name: 'Char', is_user: false, mes: 'Hello' },
    ];
}

/**
 * Serializes a chat array the same way trySaveChat does.
 * @param {object[]} chatData Chat array
 * @returns {string} JSONL string
 */
function toJsonl(chatData) {
    return chatData.map(m => JSON.stringify(m)).join('\n');
}

describe('trySaveChat integrity check', () => {
    let tmpDir;
    let chatFile;
    let backupDir;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-integrity-'));
        chatFile = path.join(tmpDir, 'chat.jsonl');
        backupDir = path.join(tmpDir, 'backups');
        fs.mkdirSync(backupDir);
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function save(chatData, { force = false, newChat = false } = {}) {
        return chats.trySaveChat(chatData, chatFile, force, 'default-user', 'Char', backupDir, newChat);
    }

    test('writes a new file when none exists', async () => {
        const chatData = makeChat(SLUG);
        await save(chatData);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(chatData));
    });

    // Windows refuses to rename over a file another handle has open, so the replace race only exists on POSIX.
    test.each(process.platform === 'win32' ? ['delete'] : ['replace', 'delete'])('rejects a save if another writer performs a %s during the header read', async action => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const newer = toJsonl(makeChat(OTHER_SLUG));
        const openStream = fs.createReadStream;
        const spy = jest.spyOn(fs, 'createReadStream').mockImplementationOnce((file, options) => {
            const stream = openStream(file, options);
            // The reader now has a descriptor for the old file, even if its path changes.
            stream.once('open', () => {
                if (action === 'delete') {
                    fs.unlinkSync(chatFile);
                } else {
                    fs.writeFileSync(chatFile + '.new', newer);
                    fs.renameSync(chatFile + '.new', chatFile);
                }
            });
            return stream;
        });
        try {
            await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
            const remaining = fs.existsSync(chatFile) ? fs.readFileSync(chatFile, 'utf8') : null;
            expect(remaining).toBe(action === 'delete' ? null : newer);
        } finally {
            spy.mockRestore();
        }
    });

    test('rejects a stale save whose sequence is older than the stored one', async () => {
        const newer = makeChat(SLUG, 2000);
        newer[1].mes = 'Newer';
        fs.writeFileSync(chatFile, toJsonl(newer));
        const stale = makeChat(SLUG, 1000);
        stale[1].mes = 'Stale';
        await expect(save(stale)).rejects.toThrow(/stale chat save/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newer));
    });

    test('accepts a save with a newer or equal sequence', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG, 2000)));
        const equal = makeChat(SLUG, 2000);
        equal[1].mes = 'Equal';
        await save(equal);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(equal));
        const newer = makeChat(SLUG, 3000);
        newer[1].mes = 'Newer';
        await save(newer);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newer));
    });

    test('accepts saves without a sequence on either side (legacy clients and files)', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG, 2000)));
        const legacyClient = makeChat(SLUG);
        legacyClient[1].mes = 'Legacy client';
        await save(legacyClient);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(legacyClient));
        const sequenced = makeChat(SLUG, 1000);
        sequenced[1].mes = 'Sequenced over legacy file';
        await save(sequenced);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(sequenced));
    });

    test('a forced save bypasses the stale sequence check', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG, 2000)));
        const stale = makeChat(SLUG, 1000);
        stale[1].mes = 'Forced';
        await save(stale, { force: true });
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(stale));
    });

    test('overwrites when the integrity slug matches', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const newChat = makeChat(SLUG);
        newChat[1].mes = 'Updated';
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('allows saving when only the file metadata change time has changed', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const newChat = makeChat(SLUG);
        newChat[1].mes = 'Updated';
        const statSync = fs.statSync;
        let observations = 0;
        const spy = jest.spyOn(fs, 'statSync').mockImplementation((file, options) => {
            const stats = statSync(file, options);
            // Reproduce the reported metadata-only change regardless of the filesystem's timestamp behavior.
            if (file === chatFile && options?.bigint && ++observations === 2) {
                stats.ctimeNs += 1000000000n;
            }
            return stats;
        });
        try {
            await save(newChat);
            expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
        } finally {
            spy.mockRestore();
        }
    });

    test('rejects a same-size in-place content change during the header read', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const olderTime = new Date(Date.now() - 60000);
        fs.utimesSync(chatFile, olderTime, olderTime);
        const newer = makeChat(SLUG);
        newer[1].mes = 'World';
        const openStream = fs.createReadStream;
        const spy = jest.spyOn(fs, 'createReadStream').mockImplementationOnce((file, options) => {
            const stream = openStream(file, options);
            stream.once('open', () => fs.writeFileSync(chatFile, toJsonl(newer)));
            return stream;
        });
        try {
            await expect(save(makeChat(SLUG))).rejects.toThrow(/file changed during the integrity check/i);
            expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newer));
        } finally {
            spy.mockRestore();
        }
    });

    test('rejects an overlapping save after another save replaces the chat with the same integrity slug', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const stale = makeChat(SLUG);
        stale[1].mes = 'Stale';
        const newer = makeChat(SLUG);
        newer[1].mes = 'Newer';

        let releaseOpen;
        const ready = new Promise(resolve => { releaseOpen = resolve; });
        const openStream = fs.createReadStream;
        const spy = jest.spyOn(fs, 'createReadStream').mockImplementationOnce((file, options) => {
            // Delay the first read until the competing save finishes. No file handle is held open during replacement.
            return openStream(file, {
                ...options,
                fs: {
                    open: (...args) => { ready.then(() => fs.open(...args)); },
                    read: fs.read,
                    close: fs.close,
                },
            });
        });
        try {
            const staleSave = save(stale);
            const newerSave = save(newer).finally(releaseOpen);
            const [staleResult, newerResult] = await Promise.allSettled([staleSave, newerSave]);
            expect(newerResult.status).toBe('fulfilled');
            expect(staleResult).toMatchObject({
                status: 'rejected',
                reason: expect.objectContaining({ message: expect.stringMatching(/file changed during the integrity check/i) }),
            });
            expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newer));
        } finally {
            spy.mockRestore();
        }
    });

    test('refuses to overwrite when the integrity slug mismatches and keeps the original bytes', async () => {
        const originalBytes = toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(OTHER_SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('overwrites a legacy chat whose header has no integrity metadata', async () => {
        const legacyHeader = JSON.stringify({ user_name: 'User', character_name: 'Char', create_date: '2023-01-01' });
        fs.writeFileSync(chatFile, legacyHeader + '\n' + JSON.stringify({ name: 'Char', mes: 'Old' }));
        const newChat = makeChat(SLUG);
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('overwrites an empty file', async () => {
        fs.writeFileSync(chatFile, '');
        const newChat = makeChat(SLUG);
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('refuses to overwrite a non-empty file with an unparseable first line and keeps the original bytes', async () => {
        const originalBytes = 'this is not json{{{';
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('refuses to overwrite a truncated header and keeps the original bytes', async () => {
        const originalBytes = toJsonl(makeChat(SLUG)).slice(0, 25);
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('refuses to overwrite when the first line parses to a non-object', async () => {
        const originalBytes = '42\n' + JSON.stringify({ name: 'Char', mes: 'Orphan' });
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('refuses to overwrite when the file starts with a blank line but has content below', async () => {
        const originalBytes = '\n' + toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('ignores a UTF-8 BOM in front of a valid matching header', async () => {
        fs.writeFileSync(chatFile, BOM + toJsonl(makeChat(SLUG)));
        const newChat = makeChat(SLUG);
        newChat[1].mes = 'Updated';
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('still checks the integrity slug behind a UTF-8 BOM', async () => {
        const originalBytes = BOM + toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(OTHER_SLUG))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('force overwrites a corrupted file when the user confirmed', async () => {
        fs.writeFileSync(chatFile, 'this is not json{{{');
        const newChat = makeChat(SLUG);
        await save(newChat, { force: true });
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('force overwrites a mismatching file when the user confirmed', async () => {
        fs.writeFileSync(chatFile, toJsonl(makeChat(SLUG)));
        const newChat = makeChat(OTHER_SLUG);
        await save(newChat, { force: true });
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('refuses to overwrite an existing chat with an integrity slug when the incoming chat has no slug', async () => {
        const originalBytes = toJsonl(makeChat(SLUG));
        fs.writeFileSync(chatFile, originalBytes);
        await expect(save(makeChat(null))).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('still allows saving without an integrity slug to a new or legacy file', async () => {
        const newChat = makeChat(null);
        await save(newChat);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
    });

    test('refuses a new chat over a file that already has messages, with or without a slug', async () => {
        for (const slug of [SLUG, null]) {
            const originalBytes = toJsonl(makeChat(slug));
            fs.writeFileSync(chatFile, originalBytes);
            await expect(save(makeChat(slug ?? OTHER_SLUG), { newChat: true })).rejects.toThrow(/integrity check failed/i);
            expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
        }
    });

    test('allows a new chat over a missing file or a file without messages', async () => {
        const newChat = makeChat(SLUG);
        await save(newChat, { newChat: true });
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
        for (const lines of [[newChat[0]], [newChat[0], null]]) {
            fs.writeFileSync(chatFile, toJsonl(lines));
            await save(newChat, { newChat: true });
            expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl(newChat));
        }
    });
});

describe('getChatData', () => {
    let tmpDir;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-get-'));
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('returns an empty array for a missing file', () => {
        expect(chats.getChatData(path.join(tmpDir, 'missing.jsonl'))).toEqual([]);
    });

    test('returns the parsed lines of an existing file', () => {
        const chat = makeChat(SLUG);
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, toJsonl(chat));
        expect(chats.getChatData(file)).toEqual(chat);
    });

    test('throws instead of returning an empty chat when the file cannot be read', () => {
        // A directory named like a chat file exists but cannot be read as a file
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.mkdirSync(file);
        expect(() => chats.getChatData(file)).toThrow();
    });

    test('throws instead of returning an empty chat when the path cannot be read', () => {
        // Any error other than a missing file, here a folder where the file should be (EISDIR on every platform)
        const folder = path.join(tmpDir, 'chat.jsonl');
        fs.mkdirSync(folder);
        expect(() => chats.getChatData(folder)).toThrow();
    });

    test('returns a file that has only a header', () => {
        const header = makeChat(SLUG)[0];
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, toJsonl([header]) + '\n');
        expect(chats.getChatData(file)).toEqual([header]);
    });

    test('throws instead of returning only the header when no message line can be parsed', () => {
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, toJsonl([makeChat(SLUG)[0]]) + '\n{"name":"Char","mes":"Hel');
        expect(() => chats.getChatData(file)).toThrow();
    });

    test('throws instead of leaving out a message line that cannot be parsed', () => {
        const lines = makeChat(SLUG).map(m => JSON.stringify(m));
        lines.splice(1, 0, '{"name":"Char","mes":"Hel');
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, lines.join('\n'));
        expect(() => chats.getChatData(file)).toThrow();
    });

    test.each(['null', 'false', '0', '""', 'true', '[]'])('rejects %s on the first line even when a message follows', line => {
        const file = path.join(tmpDir, 'chat.jsonl');
        const message = makeChat(SLUG)[1];
        fs.writeFileSync(file, line + '\n' + JSON.stringify(message));
        expect(() => chats.getChatData(file)).toThrow();
    });

    test.each([false, 0, ''])('rejects a %p message instead of silently dropping it', value => {
        const [header, message] = makeChat(SLUG);
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, toJsonl([header, value, message]));
        expect(() => chats.getChatData(file)).toThrow();
    });

    test('keeps the first message of a legacy group chat without a header', () => {
        const message = makeChat(SLUG)[1];
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, toJsonl([message]));
        expect(chats.getChatData(file)).toEqual([message]);
    });

    test('leaves out a null line, which a chat array with a gap leaves in the file', () => {
        const [header, message] = makeChat(SLUG);
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, toJsonl([header, null, message]));
        expect(chats.getChatData(file)).toEqual([header, message]);
    });

    test('reads the header of a file that starts with a byte order mark', () => {
        const chat = makeChat(null);
        const file = path.join(tmpDir, 'chat.jsonl');
        fs.writeFileSync(file, '\uFEFF' + toJsonl(chat));
        expect(chats.getChatData(file)).toEqual(chat);
    });
});
