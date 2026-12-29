import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { read, write } from '../src/character-card-parser.js';

const avatar = fs.readFileSync(new URL('../public/img/ai4.png', import.meta.url));
const card = { spec: 'chara_card_v2', name: 'Alice', chat: 'Alice - chat', data: { name: 'Alice', extensions: { custom: 1 } } };

let root, directories, duplicate;

beforeAll(async () => {
    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(path.resolve('../default/config.yaml'));
    const { router } = await import('../src/endpoints/characters.js');
    duplicate = router.stack.find(layer => layer.route?.path === '/duplicate').route.stack.at(-1).handle;
});

beforeEach(() => {
    for (const method of ['info', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-duplicate-'));
    directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats') };
    for (const directory of Object.values(directories)) fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directories.characters, 'Alice.png'), write(avatar, JSON.stringify(card)));
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

const readFile = (/** @type {string} */ name) => fs.readFileSync(path.join(directories.characters, name));

async function duplicateAlice(body = {}) {
    const result = { code: 200, data: undefined };
    const res = {
        sendStatus: status => { result.code = status; },
        status: status => { result.code = status; return res; },
        send: data => { result.data = data; },
    };
    await duplicate({ user: { directories }, body: { avatar_url: 'Alice.png', ...body } }, res);
    return result;
}

test('gives the copy the new name and leaves everything else alone', async () => {
    const original = readFile('Alice.png');
    expect(await duplicateAlice({ new_name: 'Bob' })).toEqual({ code: 200, data: { path: 'Bob.png' } });

    const copy = JSON.parse(read(readFile('Bob.png')));
    expect(copy).toMatchObject({ name: 'Bob', chat: card.chat, data: { name: 'Bob', extensions: card.data.extensions } });
    expect(write(readFile('Bob.png'), JSON.stringify(card))).toEqual(original);
    expect(readFile('Alice.png')).toEqual(original);
});

test('does not reuse the file or the chats of another character', async () => {
    fs.writeFileSync(path.join(directories.characters, 'Bob.png'), 'other card');
    fs.mkdirSync(path.join(directories.chats, 'Bob1'));
    expect((await duplicateAlice({ new_name: 'Bob' })).data).toEqual({ path: 'Bob2.png' });
    expect(readFile('Bob.png').toString()).toBe('other card');
});

test.each(['', '..', '?', null])('rejects the unusable name %j', async new_name => {
    expect((await duplicateAlice({ new_name })).code).toBe(400);
    expect(fs.readdirSync(directories.characters)).toEqual(['Alice.png']);
});

test('reports a card that cannot be read', async () => {
    fs.writeFileSync(path.join(directories.characters, 'Alice.png'), 'broken');
    expect(await duplicateAlice({ new_name: 'Bob' })).toEqual({ code: 500, data: { error: true } });
    expect(fs.readdirSync(directories.characters)).toEqual(['Alice.png']);
});

test('makes an identical copy when no name is given', async () => {
    expect((await duplicateAlice()).data).toEqual({ path: 'Alice_1.png' });
    expect(readFile('Alice_1.png')).toEqual(readFile('Alice.png'));
});
