import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

// chats.js reads these config values at module load, and environment variables take precedence over config.yaml
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '200';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'false';
process.env.SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS = '1';

describe('chat export', () => {
    let server;
    let baseUrl;
    let workDir;

    beforeAll(async () => {
        jest.spyOn(console, 'error').mockImplementation(() => { });
        jest.spyOn(console, 'info').mockImplementation(() => { });
        workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-export-'));
        const directories = { chats: path.join(workDir, 'chats'), groupChats: path.join(workDir, 'group chats') };
        fs.mkdirSync(path.join(directories.chats, 'Char'), { recursive: true });
        fs.mkdirSync(directories.groupChats, { recursive: true });
        fs.writeFileSync(path.join(directories.groupChats, 'group.jsonl'), [
            JSON.stringify({ user_name: 'User', character_name: 'unused' }),
            JSON.stringify({ name: 'Char', mes: 'Hello' }),
        ].join('\n'));

        const { router } = await import('../src/endpoints/chats.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = /** @type {any} */ ({ directories });
            next();
        });
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(workDir, { recursive: true, force: true });
        jest.restoreAllMocks();
    });

    const exportChat = (file, format) => fetch(`${baseUrl}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file, format, is_group: true, exportfilename: 'out.txt' }),
    });

    test('exports a group chat as text', async () => {
        const response = await exportChat('group.jsonl', 'txt');

        expect(response.status).toBe(200);
        expect((await response.json()).result).toBe('Char: Hello\n\n');
    });

    test.each(['txt', 'jsonl'])('answers a folder name with 404 as %s', async (format) => {
        const response = await exportChat('..', format);

        expect(response.status).toBe(404);
        expect((await exportChat('group.jsonl', 'txt')).status).toBe(200);
    });
});
