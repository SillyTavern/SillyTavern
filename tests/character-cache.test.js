import { afterAll, beforeAll, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let root, directories, diskCache, getCharacter;

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-character-cache-'));
    directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats') };
    fs.mkdirSync(directories.characters);
    global.DATA_ROOT = root;

    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(path.resolve('../default/config.yaml'));
    const characters = await import('../src/endpoints/characters.js');
    diskCache = characters.diskCache;
    getCharacter = characters.router.stack.find(layer => layer.route?.path === '/get').route.stack.at(-1).handle;
});

afterAll(() => {
    diskCache.dispose();
    fs.rmSync(root, { recursive: true, force: true });
});

test('a card read from the disk cache is kept in the memory cache', async () => {
    // The file itself is not a readable card, so its data can only come from a cache
    const file = path.join(directories.characters, 'Alice.png');
    fs.writeFileSync(file, 'not an image');
    const card = { spec: 'chara_card_v2', spec_version: '2.0', name: 'Alice', data: { name: 'Alice' } };
    const cache = await diskCache.instance();
    await cache.setItem(`${file}-${fs.statSync(file).mtimeMs}`, JSON.stringify(card));

    const readName = async () => {
        const response = { send: jest.fn(), sendStatus: jest.fn() };
        await getCharacter({ user: { directories }, body: { avatar_url: 'Alice.png' } }, response);
        return response.send.mock.calls[0]?.[0]?.name;
    };

    expect(await readName()).toBe('Alice');
    await cache.clear();
    expect(await readName()).toBe('Alice');
});
