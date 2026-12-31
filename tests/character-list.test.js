import { afterAll, beforeAll, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let root, directories, getAllCharacters;

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-character-list-'));
    directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats') };
    fs.mkdirSync(directories.characters);
    global.DATA_ROOT = root;
    process.env.SILLYTAVERN_PERFORMANCE_USEDISKCACHE = 'false';

    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(path.resolve('../default/config.yaml'));
    const { router } = await import('../src/endpoints/characters.js');
    getAllCharacters = router.stack.find(layer => layer.route?.path === '/all').route.stack.at(-1).handle;
});

afterAll(() => {
    delete process.env.SILLYTAVERN_PERFORMANCE_USEDISKCACHE;
    fs.rmSync(root, { recursive: true, force: true });
});

test('other requests get a turn while a long character list is built', async () => {
    const { write } = await import('../src/character-card-parser.js');
    const names = Array.from({ length: 600 }, (_, i) => `Card ${String(i).padStart(3, '0')}`);
    for (const name of names) {
        const data = { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [] };
        const card = { spec: 'chara_card_v2', spec_version: '2.0', name, data };
        fs.writeFileSync(path.join(directories.characters, `${name}.png`), write(PIXEL, JSON.stringify(card)));
    }

    const requestList = () => {
        const response = { send: jest.fn(), status: jest.fn().mockReturnThis() };
        return { response, done: getAllCharacters({ user: { directories } }, response) };
    };
    // The first list fills the memory cache, so that the second one has no file reads to wait for
    await requestList().done;

    const { response, done } = requestList();
    await new Promise(resolve => setImmediate(resolve));
    expect(response.send).not.toHaveBeenCalled();

    await done;
    expect(response.send.mock.calls[0][0].map(character => character.name)).toEqual(names);
});
