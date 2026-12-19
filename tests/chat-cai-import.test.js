import { expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

test('CAI Tools histories imported in the same millisecond get distinct files', async () => {
    const { router } = await import('../src/endpoints/chats.js');
    const handle = router.stack.find(layer => layer.route?.path === '/import').route.stack.at(-1).handle;
    const chats = fs.mkdtempSync(path.join(os.tmpdir(), 'st-cai-'));
    try {
        jest.spyOn(Date, 'now').mockReturnValue(1700000000000);
        const folder = path.join(chats, 'Bob');
        fs.mkdirSync(folder);
        const texts = ['one', 'two', 'three'];
        const histories = texts.map(text => ({ msgs: [{ text, src: { is_human: false } }] }));
        fs.writeFileSync(path.join(chats, 'input.json'), JSON.stringify({ histories: { histories } }));
        const body = { file_type: 'json', avatar_url: 'Bob.png', character_name: 'Bob', user_name: 'User' };
        const file = { destination: chats, filename: 'input.json' };
        const send = jest.fn();
        await handle({ user: { directories: { chats } }, body, file }, { send });
        const result = send.mock.calls[0][0];
        expect(result.res).toBe(true);
        expect(new Set(result.fileNames).size).toBe(3);
        const messages = result.fileNames.map(name => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8').split('\n')[1]));
        expect(messages.map(message => message.mes)).toEqual(texts);
    } finally {
        jest.restoreAllMocks();
        fs.rmSync(chats, { recursive: true, force: true });
    }
});
