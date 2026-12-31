import { beforeAll, beforeEach, afterEach, describe, test, expect } from '@jest/globals';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'true';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';
process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS = '2';

/** @type {import('../src/endpoints/chats.js')} */
let chats;

beforeAll(async () => {
    chats = await import('../src/endpoints/chats.js');
});

const BOM = String.fromCharCode(0xFEFF);
const SLUG = '2f8b9c10-4e3d-4a12-9b81-112233445566';
const OTHER_SLUG = '9c0a7e44-1f2a-4c33-8d91-998877665544';

/**
 * Builds a chat array with header and initial message.
 * @param {string|null} slug Integrity slug
 * @param {object[]} [extraMessages=[]] Additional initial messages
 * @returns {object[]}
 */
function makeChat(slug, extraMessages = []) {
    const metadata = slug ? { integrity: slug, tainted: true } : { tainted: true };
    return [
        { user_name: 'unused', character_name: 'unused', chat_metadata: metadata },
        { name: 'Char', is_user: false, mes: 'Hello world', extra: {} },
        ...extraMessages,
    ];
}

/**
 * Serializes chat array in exact JSONL format used by trySaveChat.
 * @param {object[]} chatData
 * @returns {string}
 */
function toJsonl(chatData) {
    return chatData.map(m => JSON.stringify(m)).join('\n');
}

describe('tryAppendChat & /api/chats/append', () => {
    let tmpDir;
    let chatsDir;
    let backupDir;
    let chatFile;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-append-'));
        chatsDir = path.join(tmpDir, 'chats');
        backupDir = path.join(tmpDir, 'backups');
        fs.mkdirSync(path.join(chatsDir, 'Char'), { recursive: true });
        fs.mkdirSync(backupDir, { recursive: true });
        chatFile = path.join(chatsDir, 'Char', 'session.jsonl');
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function saveFull(chatData, { force = false, cardName = 'Char', file = chatFile } = {}) {
        return chats.trySaveChat(chatData, file, force, 'default-user', cardName, backupDir);
    }

    function appendMsgs(messages, state, { slug = SLUG, cardName = 'Char', file = chatFile } = {}) {
        return chats.tryAppendChat(messages, file, {
            expectedSize: state.file_size,
            expectedTailHash: state.tail_hash,
            integritySlug: slug,
            handle: 'default-user',
            cardName,
            backupDirectory: backupDir,
        });
    }

    test('single and chained appends produce byte-for-byte identical JSONL to full trySaveChat', async () => {
        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat);

        const m1 = { name: 'User', is_user: true, mes: 'First reply', extra: { token_count: 3 } };
        const s1 = await appendMsgs([m1], s0);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl([...baseChat, m1]));
        expect(s1.file_size).toBe(fs.statSync(chatFile).size);

        const m2 = { name: 'Char', is_user: false, mes: 'Second reply', swipes: ['Second reply'], swipe_id: 0, extra: {} };
        const m3 = { name: 'User', is_user: true, mes: 'Third reply', extra: {} };
        const s2 = await appendMsgs([m2, m3], s1);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(toJsonl([...baseChat, m1, m2, m3]));
        expect(s2.file_size).toBe(fs.statSync(chatFile).size);
        expect(chats.getChatData(chatFile)).toEqual([...baseChat, m1, m2, m3]);
    });

    test('preserves special characters, newlines, CJK, emoji, quotes, and Unicode separators cleanly', async () => {
        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat);

        const tricky = {
            name: '雷电将军',
            is_user: false,
            mes: 'Line1\nLine2\r\n"Quoted" \\backslash\\ 🎭 \u2028sep\u2029 end',
            extra: { nested: { arr: [1, 'a\nb'], flag: true } },
        };
        await appendMsgs([tricky], s0);

        const loaded = chats.getChatData(chatFile);
        expect(loaded).toHaveLength(3);
        expect(loaded[2]).toEqual(tricky);
    });

    test('does not insert an extra blank line when existing file already ends with LF', async () => {
        const baseChat = makeChat(SLUG);
        fs.writeFileSync(chatFile, toJsonl(baseChat) + '\n', 'utf8');
        const tail = await chats.getChatFileTailState(chatFile);
        expect(tail.endsWithNewline).toBe(true);

        const m1 = { name: 'User', is_user: true, mes: 'After trailing LF', extra: {} };
        await appendMsgs([m1], { file_size: tail.size, tail_hash: tail.tailHash });

        const raw = fs.readFileSync(chatFile, 'utf8');
        expect(raw.includes('\n\n')).toBe(false);
        expect(chats.getChatData(chatFile)).toEqual([...baseChat, m1]);
    });

    test('works cleanly on files with a UTF-8 BOM and matching integrity slug', async () => {
        const baseChat = makeChat(SLUG);
        fs.writeFileSync(chatFile, BOM + toJsonl(baseChat), 'utf8');
        const tail = await chats.getChatFileTailState(chatFile);

        const m1 = { name: 'User', is_user: true, mes: 'After BOM', extra: {} };
        await appendMsgs([m1], { file_size: tail.size, tail_hash: tail.tailHash });

        const loaded = chats.getChatData(chatFile);
        expect(loaded[loaded.length - 1]).toEqual(m1);
    });

    test('rejects with integrity error on slug mismatch and leaves disk bytes untouched', async () => {
        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat);
        const originalBytes = fs.readFileSync(chatFile, 'utf8');

        await expect(
            appendMsgs([{ name: 'User', is_user: true, mes: 'Bad slug' }], s0, { slug: OTHER_SLUG }),
        ).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('rejects with integrity error on corrupted first line and leaves disk bytes untouched', async () => {
        const originalBytes = 'corrupted-header{{{';
        fs.writeFileSync(chatFile, originalBytes, 'utf8');
        const tail = await chats.getChatFileTailState(chatFile);

        await expect(
            appendMsgs([{ name: 'User', is_user: true, mes: 'Should fail' }], { file_size: tail.size, tail_hash: tail.tailHash }),
        ).rejects.toThrow(/integrity check failed/i);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('rejects with AppendConflictError when file is missing or empty without creating broken file', async () => {
        await expect(
            appendMsgs([{ name: 'User', is_user: true, mes: 'No file' }], { file_size: 100, tail_hash: 'abc' }),
        ).rejects.toBeInstanceOf(chats.AppendConflictError);
        expect(fs.existsSync(chatFile)).toBe(false);

        fs.writeFileSync(chatFile, '', 'utf8');
        await expect(
            appendMsgs([{ name: 'User', is_user: true, mes: 'Empty file' }], { file_size: 100, tail_hash: 'abc' }),
        ).rejects.toBeInstanceOf(chats.AppendConflictError);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe('');
    });

    test('detects stale expected_size (external append in another tab) and preserves disk bytes', async () => {
        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat);

        // Simulate Tab B appending a message first
        const tabBMsg = { name: 'User', is_user: true, mes: 'From Tab B', extra: {} };
        await appendMsgs([tabBMsg], s0);
        const bytesAfterTabB = fs.readFileSync(chatFile, 'utf8');

        // Tab A attempts to append using stale s0
        await expect(
            appendMsgs([{ name: 'User', is_user: true, mes: 'From Tab A' }], s0),
        ).rejects.toBeInstanceOf(chats.AppendConflictError);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(bytesAfterTabB);
    });

    test('detects same-byte-length tail edit via tail_hash mismatch and preserves disk bytes', async () => {
        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat);

        // Overwrite with exact same byte length ("Hello world" -> "Hallo warld")
        const edited = makeChat(SLUG);
        edited[1].mes = 'Hallo warld';
        const sEdited = await saveFull(edited);
        expect(sEdited.file_size).toBe(s0.file_size);
        expect(sEdited.tail_hash).not.toBe(s0.tail_hash);

        const bytesAfterEdit = fs.readFileSync(chatFile, 'utf8');
        await expect(
            appendMsgs([{ name: 'User', is_user: true, mes: 'Stale tail' }], s0),
        ).rejects.toBeInstanceOf(chats.AppendConflictError);
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(bytesAfterEdit);
    });

    test('serializes concurrent racing appends so exactly one wins and JSONL stays valid', async () => {
        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat);

        const results = await Promise.allSettled([
            appendMsgs([{ name: 'User', is_user: true, mes: 'Race A' }], s0),
            appendMsgs([{ name: 'User', is_user: true, mes: 'Race B' }], s0),
        ]);

        const fulfilled = results.filter(r => r.status === 'fulfilled');
        const rejected = results.filter(r => r.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toBeInstanceOf(chats.AppendConflictError);

        const loaded = chats.getChatData(chatFile);
        expect(loaded).toHaveLength(3);
        expect(['Race A', 'Race B']).toContain(loaded[2].mes);
    });

    test('rejects invalid message payloads without modifying disk', async () => {
        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat);
        const originalBytes = fs.readFileSync(chatFile, 'utf8');

        await expect(appendMsgs([], s0)).rejects.toThrow();
        await expect(appendMsgs([null], s0)).rejects.toThrow();
        await expect(appendMsgs(['raw string'], s0)).rejects.toThrow();
        await expect(appendMsgs([[1, 2, 3]], s0)).rejects.toThrow();
        expect(fs.readFileSync(chatFile, 'utf8')).toBe(originalBytes);
    });

    test('writes throttled backup containing appended content and honors CJK backup keys', async () => {
        const cjkDir = path.join(chatsDir, '雷电将军');
        fs.mkdirSync(cjkDir, { recursive: true });
        const cjkFile = path.join(cjkDir, 'cjk.jsonl');

        const baseChat = makeChat(SLUG);
        const s0 = await saveFull(baseChat, { cardName: '雷电将军', file: cjkFile });
        const appended = { name: 'User', is_user: true, mes: 'Backed up message', extra: {} };
        await appendMsgs([appended], s0, { cardName: '雷电将军', file: cjkFile });

        const key = chats.getBackupKey('雷电将军');
        const backupFiles = fs.readdirSync(backupDir).filter(f => f.startsWith(`chat_${key}_`)).sort();
        expect(backupFiles.length).toBeGreaterThanOrEqual(1);
        const latestBackup = fs.readFileSync(path.join(backupDir, backupFiles[backupFiles.length - 1]), 'utf8');
        expect(latestBackup).toContain('Backed up message');
    });

    test('handles large > 4KB trailing files accurately via O(1) tail hashing', async () => {
        const filler = Array.from({ length: 40 }, (_, i) => ({
            name: 'Char',
            is_user: false,
            mes: `Long message #${i}: ` + 'x'.repeat(500),
            extra: {},
        }));
        const baseChat = makeChat(SLUG, filler);
        const s0 = await saveFull(baseChat);
        expect(s0.file_size).toBeGreaterThan(20_000);

        const mNew = { name: 'User', is_user: true, mes: 'Appended past 20KB', extra: {} };
        const s1 = await appendMsgs([mNew], s0);
        expect(s1.file_size).toBeGreaterThan(s0.file_size);
        expect(s1.tail_hash).not.toBe(s0.tail_hash);

        const loaded = chats.getChatData(chatFile);
        expect(loaded).toHaveLength(baseChat.length + 1);
        expect(loaded[loaded.length - 1]).toEqual(mNew);
    });

    describe('Express HTTP router integration (/save, /get, /append)', () => {
        let server;
        let baseUrl;

        beforeEach(async () => {
            const app = express();
            app.use(express.json({ limit: '5mb' }));
            app.use((req, _res, next) => {
                req.user = {
                    profile: { handle: 'default-user' },
                    directories: {
                        chats: chatsDir,
                        backups: backupDir,
                        groupChats: path.join(tmpDir, 'groups'),
                    },
                };
                next();
            });
            app.use('/api/chats', chats.router);
            await new Promise((resolve) => {
                server = http.createServer(app).listen(0, '127.0.0.1', () => {
                    const addr = server.address();
                    baseUrl = `http://127.0.0.1:${addr.port}`;
                    resolve();
                });
            });
        });

        afterEach(async () => {
            await new Promise((resolve) => server.close(resolve));
        });

        async function post(endpoint, body) {
            const res = await fetch(`${baseUrl}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { /* non-json */ }
            return { status: res.status, headers: res.headers, json, text };
        }

        test('full lifecycle: /save returns tail state -> /get returns headers -> /append succeeds -> stale returns 409 -> integrity returns 400', async () => {
            const baseChat = makeChat(SLUG);
            const saveRes = await post('/api/chats/save', {
                avatar_url: 'Char.png',
                file_name: 'session',
                chat: baseChat,
            });
            expect(saveRes.status).toBe(200);
            expect(saveRes.json.ok).toBe(true);
            expect(saveRes.json.file_size).toBeGreaterThan(0);
            expect(saveRes.json.tail_hash).toMatch(/^[0-9a-f]{64}$/);

            const getRes = await post('/api/chats/get', {
                avatar_url: 'Char.png',
                file_name: 'session',
            });
            expect(getRes.status).toBe(200);
            expect(Array.isArray(getRes.json)).toBe(true);
            expect(Number(getRes.headers.get('x-chat-file-size'))).toBe(saveRes.json.file_size);
            expect(getRes.headers.get('x-chat-tail-hash')).toBe(saveRes.json.tail_hash);

            const m1 = { name: 'User', is_user: true, mes: 'HTTP appended', extra: {} };
            const appRes = await post('/api/chats/append', {
                avatar_url: 'Char.png',
                file_name: 'session',
                integrity: SLUG,
                expected_size: saveRes.json.file_size,
                expected_tail_hash: saveRes.json.tail_hash,
                messages: [m1],
            });
            expect(appRes.status).toBe(200);
            expect(appRes.json.ok).toBe(true);
            expect(appRes.json.file_size).toBeGreaterThan(saveRes.json.file_size);

            // Reusing old state returns 409 stale
            const staleRes = await post('/api/chats/append', {
                avatar_url: 'Char.png',
                file_name: 'session',
                integrity: SLUG,
                expected_size: saveRes.json.file_size,
                expected_tail_hash: saveRes.json.tail_hash,
                messages: [m1],
            });
            expect(staleRes.status).toBe(409);
            expect(staleRes.json).toEqual({ error: 'stale' });

            // Wrong integrity returns 400 integrity
            const badIntegrityRes = await post('/api/chats/append', {
                avatar_url: 'Char.png',
                file_name: 'session',
                integrity: OTHER_SLUG,
                expected_size: appRes.json.file_size,
                expected_tail_hash: appRes.json.tail_hash,
                messages: [m1],
            });
            expect(badIntegrityRes.status).toBe(400);
            expect(badIntegrityRes.json).toEqual({ error: 'integrity' });

            // Path traversal or malformed body returns 400
            const badPath = await post('/api/chats/append', {
                avatar_url: '../escape.png',
                file_name: 'session',
                integrity: SLUG,
                expected_size: appRes.json.file_size,
                expected_tail_hash: appRes.json.tail_hash,
                messages: [m1],
            });
            expect(badPath.status).toBe(400);

            const emptyMsgs = await post('/api/chats/append', {
                avatar_url: 'Char.png',
                file_name: 'session',
                integrity: SLUG,
                expected_size: appRes.json.file_size,
                expected_tail_hash: appRes.json.tail_hash,
                messages: [],
            });
            expect(emptyMsgs.status).toBe(400);
        });
    });
});
