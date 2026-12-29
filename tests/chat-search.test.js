import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import express from 'express';

// chats.js reads these config values at module load. Environment variables take
// precedence over config.yaml, so the module imports without a config file.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

describe('/api/chats/search', () => {
    let tmpDir;
    let server;
    let baseUrl;

    /** Writes a chat file with the given messages. A higher age makes the file older. */
    function writeChat(filePath, messages, age) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const header = { user_name: 'User', character_name: 'Char', chat_metadata: {} };
        const lines = messages.map((mes, index) => ({ name: index % 2 ? 'User' : 'Char', is_user: !!(index % 2), mes, send_date: '2026-01-01T00:00:00.000Z' }));
        fs.writeFileSync(filePath, [header, ...lines].map(line => JSON.stringify(line)).join('\n'));
        const time = new Date(Date.UTC(2026, 0, 31 - age));
        fs.utimesSync(filePath, time, time);
    }

    async function search(body) {
        const response = await fetch(`${baseUrl}/search`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        expect(response.status).toBe(200);
        return await response.json();
    }

    beforeAll(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-search-'));
        const directories = {
            characters: path.join(tmpDir, 'characters'),
            chats: path.join(tmpDir, 'chats'),
            groups: path.join(tmpDir, 'groups'),
            groupChats: path.join(tmpDir, 'group chats'),
        };
        Object.values(directories).forEach(directory => fs.mkdirSync(directory));
        fs.writeFileSync(path.join(directories.characters, 'Alice.png'), '');
        fs.writeFileSync(path.join(directories.characters, 'Bob.png'), '');
        fs.writeFileSync(path.join(directories.groups, '1.json'), JSON.stringify({ id: '1', chats: ['party'] }));

        writeChat(path.join(directories.chats, 'Alice', 'harbour.jsonl'), ['We sail at dawn.', 'Bring the lantern.', 'Aye.'], 3);
        writeChat(path.join(directories.chats, 'Alice', 'garden.jsonl'), ['The roses bloom.'], 2);
        writeChat(path.join(directories.chats, 'Bob', 'cellar.jsonl'), [`${'a'.repeat(500)} a LANTERN flickers ${'b'.repeat(500)}`, 'Run!'], 1);
        writeChat(path.join(directories.groupChats, 'party.jsonl'), ['Who has the lantern?', 'Not me.'], 4);

        const { router } = await import('../src/endpoints/chats.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { directories };
            next();
        });
        app.use(router);
        server = await new Promise(resolve => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('searches only the given character by default', async () => {
        const results = await search({ query: 'lantern', avatar_url: 'Alice.png' });
        expect(results.map(x => x.file_name)).toEqual(['harbour']);
        expect(results[0].preview_message).toBe('Aye.');
        expect(results[0].match_message).toBe('Bring the lantern.');
        expect(results[0].avatar).toBeUndefined();
    });

    test('searches only the given group by default', async () => {
        const results = await search({ query: 'lantern', group_id: '1' });
        expect(results.map(x => x.file_name)).toEqual(['party']);
    });

    test('returns nothing without a character or group', async () => {
        expect(await search({ query: 'lantern' })).toEqual([]);
    });

    test('searches all chats, latest first, and says whose they are', async () => {
        const results = await search({ query: 'lantern', all: true });
        expect(results.map(({ file_name, avatar, group }) => ({ file_name, avatar, group }))).toEqual([
            { file_name: 'cellar', avatar: 'Bob.png' },
            { file_name: 'harbour', avatar: 'Alice.png' },
            { file_name: 'party', group: '1' },
        ]);
    });

    test('stops at the requested number of results', async () => {
        const results = await search({ query: 'lantern', all: true, max: 2 });
        expect(results.map(x => x.file_name)).toEqual(['cellar', 'harbour']);
    });

    test('finds terms that are spread over several messages', async () => {
        const results = await search({ query: 'dawn lantern', all: true });
        expect(results.map(x => x.file_name)).toEqual(['harbour']);
        expect(await search({ query: 'dawn roses', all: true })).toEqual([]);
    });

    test('matches file names without a matched message', async () => {
        const results = await search({ query: 'garden', all: true });
        expect(results.map(x => x.file_name)).toEqual(['garden']);
        expect(results[0].match_message).toBeUndefined();
    });

    test('cuts a long matched message around the term', async () => {
        const [cellar] = await search({ query: 'lantern', all: true, max: 1 });
        expect(cellar.match_message).toContain('a LANTERN flickers');
        expect(cellar.match_message.startsWith('...')).toBe(true);
        expect(cellar.match_message.endsWith('...')).toBe(true);
        expect(cellar.match_message.length).toBeLessThanOrEqual(406);
    });
});
