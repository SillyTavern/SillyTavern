import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let root, current, snapshot, restore;

beforeAll(async () => {
    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(path.resolve('../default/config.yaml'));
    const { router } = await import('../src/endpoints/settings.js');
    restore = router.stack.find(layer => layer.route?.path === '/restore-snapshot').route.stack.at(-1).handle;
});

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-settings-'));
    current = path.join(root, 'settings.json');
    snapshot = path.join(root, 'settings_alice_test.json');
    fs.writeFileSync(current, '{"old":true}');
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

async function restoreSnapshot(content) {
    fs.writeFileSync(snapshot, content);
    const user = { profile: { handle: 'alice' }, directories: { root, backups: root } };
    let code;
    const res = {
        sendStatus: jest.fn(status => { code = status; }),
        status: jest.fn(status => { code = status; return res; }),
        send: jest.fn(),
    };
    await restore({ user, body: { name: path.basename(snapshot) } }, res);
    return code;
}

test.each(['{"truncated":', 'null', '[]', '42'])('rejects invalid snapshot %s and keeps the current settings', async content => {
    expect(await restoreSnapshot(content)).toBe(400);
    expect(fs.readFileSync(current, 'utf8')).toBe('{"old":true}');
});

test('restores valid settings without reformatting them', async () => {
    const content = '{"theme":"night", "extensions":{"x":false}}';
    expect(await restoreSnapshot(content)).toBe(204);
    expect(fs.readFileSync(current, 'utf8')).toBe(content);
});

test('a failed replacement leaves both files intact', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const method of ['copyFileSync', 'renameSync']) {
        const original = fs[method];
        jest.spyOn(fs, method).mockImplementation((source, destination, ...args) => {
            if (destination === current) throw new Error('Simulated write failure');
            return original(source, destination, ...args);
        });
    }
    expect(await restoreSnapshot('{"new":true}')).toBe(500);
    expect(fs.readFileSync(current, 'utf8')).toBe('{"old":true}');
    expect(fs.readFileSync(snapshot, 'utf8')).toBe('{"new":true}');
});
