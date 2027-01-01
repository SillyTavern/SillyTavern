import { beforeAll, beforeEach, afterEach, describe, test, expect, jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// chats.js reads these config values at module load. Environment variables take
// precedence over config.yaml, so the module imports without a config file.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

/** @type {import('../src/endpoints/chats.js')} */
let chats;

beforeAll(async () => {
    chats = await import('../src/endpoints/chats.js');
});

function makeChatJsonl() {
    return [
        JSON.stringify({ user_name: 'User', character_name: 'Char', chat_metadata: { note: 'meta' } }),
        JSON.stringify({ name: 'Char', is_user: false, mes: 'First message', send_date: '2026-01-01T00:00:00.000Z' }),
        JSON.stringify({ name: 'User', is_user: true, mes: 'Second message', send_date: '2026-01-02T00:00:00.000Z' }),
    ].join('\n');
}

describe('getChatInfo', () => {
    let tmpDir;
    let chatFile;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-info-'));
        chatFile = path.join(tmpDir, 'chat.jsonl');
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('reads info from a normal chat file', async () => {
        fs.writeFileSync(chatFile, makeChatJsonl());
        const info = await chats.getChatInfo(chatFile, {}, true);
        expect(info.file_id).toBe('chat');
        expect(info.file_name).toBe('chat.jsonl');
        expect(info.chat_items).toBe(2);
        expect(info.mes).toBe('Second message');
        expect(info.last_mes).toBe('2026-01-02T00:00:00.000Z');
        expect(info.match).toBe(true);
        expect(info.chat_metadata).toEqual({ note: 'meta' });
    });

    test('returns defaults for an empty chat file', async () => {
        fs.writeFileSync(chatFile, '');
        const info = await chats.getChatInfo(chatFile);
        expect(info.file_name).toBe('chat.jsonl');
        expect(info.chat_items).toBe(0);
        expect(info.mes).toBe('[The chat is empty]');
        expect(info.match).toBe(false);
    });

    test('a large preview sends less than a quarter of the file to readline and preserves every preview field', async () => {
        const [header, message, last] = makeChatJsonl().split('\n');
        const row = JSON.stringify({ ...JSON.parse(message), mes: '白昕🌙'.repeat(100) });
        const data = header + '\n' + (row + '\n').repeat(3000) + last + '\n';
        fs.writeFileSync(chatFile, data);
        const expected = await chats.getChatInfo(chatFile, {}, true);
        delete expected.chat_metadata;
        const create = readline.createInterface;
        let bytes = 0;
        jest.spyOn(readline, 'createInterface').mockImplementation(options => {
            const reader = create(options);
            options.input.on('data', chunk => { bytes += chunk.length; });
            return reader;
        });
        expect(await chats.getChatInfo(chatFile, {}, false, null, 256 * 1024)).toEqual(expected);
        expect(bytes).toBeGreaterThan(0);
        expect(bytes).toBeLessThan(Buffer.byteLength(data) / 4);
    });

    test('tells a chat that only has its header from one with an empty message', async () => {
        const [header, message] = makeChatJsonl().split('\n');
        fs.writeFileSync(chatFile, header);
        expect(await chats.getChatInfo(chatFile)).toMatchObject({ is_empty: true, chat_items: 0, mes: '[The chat is empty]', match: true });
        fs.writeFileSync(chatFile, `${header}\n${JSON.stringify({ ...JSON.parse(message), mes: '' })}`);
        expect(await chats.getChatInfo(chatFile)).toMatchObject({ is_empty: false, chat_items: 1, mes: '[The message is empty]' });
    });

    test('compact previews preserve split characters, alternate line endings and damaged tails', async () => {
        const [header, message, last] = makeChatJsonl().split('\n');
        const large = JSON.stringify({ name: '白昕', mes: '🌙'.repeat(20000) });
        const body = [header, ...Array(800).fill(message)];
        for (const separator of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
            const prefix = body.join(separator) + separator;
            for (const tail of [last, large + separator, '{"name":', separator, last + separator + separator]) {
                fs.writeFileSync(chatFile, prefix + tail);
                const expected = await chats.getChatInfo(chatFile, {}, true);
                delete expected.chat_metadata;
                expect(await chats.getChatInfo(chatFile, {}, false, null, 4093)).toEqual(expected);
            }
        }
    });

    test('applies the matcher against message content', async () => {
        fs.writeFileSync(chatFile, makeChatJsonl());
        const matching = await chats.getChatInfo(chatFile, {}, false, lines => lines.some(l => l.includes('Second')));
        expect(matching.match).toBe(true);
        const nonMatching = await chats.getChatInfo(chatFile, {}, false, lines => lines.some(l => l.includes('nope')));
        expect(nonMatching.match).toBe(false);
    });

    test('resolves without match when the file was already deleted', async () => {
        const info = await chats.getChatInfo(path.join(tmpDir, 'gone.jsonl'));
        expect(info).toEqual({ match: false });
    });

    test('resolves without match when the file is deleted between stat and read', async () => {
        // Simulate the race: stat succeeds, but the file is gone when the stream opens
        jest.spyOn(fs.promises, 'stat').mockResolvedValue(/** @type {any} */({ size: 100, mtimeMs: 1_000_000 }));
        const info = await chats.getChatInfo(path.join(tmpDir, 'ghost.jsonl'));
        expect(info).toEqual({ match: false });
    });

    test('resolves instead of hanging when the file is truncated between stat and read', async () => {
        // Simulate the race: stat reports content, but the file is empty when read
        fs.writeFileSync(chatFile, '');
        jest.spyOn(fs.promises, 'stat').mockResolvedValue(/** @type {any} */({ size: 100, mtimeMs: 1_000_000 }));
        const info = await chats.getChatInfo(chatFile);
        expect(info.file_name).toBe('chat.jsonl');
        expect(info.chat_items).toBe(0);
        expect(info.mes).toBe('[The chat is empty]');
        expect(info.match).toBe(false);
    });

    test('rejects with the original error for non-ENOENT stat failures', async () => {
        const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        jest.spyOn(fs.promises, 'stat').mockRejectedValue(eacces);
        await expect(chats.getChatInfo(chatFile)).rejects.toThrow('EACCES');
    });

    test('resolves a degraded preview for a fully corrupted chat file', async () => {
        fs.writeFileSync(chatFile, 'not json at all\nstill not json');
        const info = await chats.getChatInfo(chatFile);
        expect(info.file_id).toBe('chat');
        expect(info.file_name).toBe('chat.jsonl');
        expect(info.chat_items).toBe(0);
        expect(info.is_empty).toBe(false);
        expect(info.mes).toBe('[The message is empty]');
        expect(info.match).toBe(true);
    });

    test('resolves a degraded preview when only the last line is unparseable', async () => {
        // e.g. a partially flushed write or an external edit truncated the final line
        fs.writeFileSync(chatFile, makeChatJsonl() + '\n' + '{"name": "User", "is_user": true, "mes": "Trunc');
        const info = await chats.getChatInfo(chatFile);
        expect(info.file_id).toBe('chat');
        expect(info.file_name).toBe('chat.jsonl');
        expect(info.chat_items).toBe(2);
        expect(info.mes).toBe('[The message is empty]');
        expect(info.match).toBe(true);
    });

    test('matcher still applies to intact messages when the last line is unparseable', async () => {
        fs.writeFileSync(chatFile, makeChatJsonl() + '\n' + '{"broken');
        const matching = await chats.getChatInfo(chatFile, {}, false, lines => lines.some(l => l.includes('Second')));
        expect(matching.match).toBe(true);
        expect(matching.file_name).toBe('chat.jsonl');
        const nonMatching = await chats.getChatInfo(chatFile, {}, false, lines => lines.some(l => l.includes('nope')));
        expect(nonMatching.match).toBe(false);
        expect(nonMatching.file_name).toBe('chat.jsonl');
    });
});
