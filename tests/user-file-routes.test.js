import express from 'express';
import { once } from 'node:events';
import { afterAll, beforeAll, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setConfigFilePath } from '../src/util.js';

let root, server, base, directories;
beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-express5-'));
    const config = path.join(root, 'config.yaml');
    fs.writeFileSync(config, 'extensions:\n  enabled: true\n');
    setConfigFilePath(config);
    const { router } = await import('../src/users.js');
    directories = Object.fromEntries(['backgrounds', 'characters', 'avatars', 'assets', 'userImages', 'files', 'extensions'].map(key => [key, path.join(root, key)]));
    for (const directory of Object.values(directories)) {
        fs.mkdirSync(path.join(directory, 'nested'), { recursive: true });
        fs.writeFileSync(path.join(directory, 'nested', 'sample file.txt'), 'synthetic');
    }
    const app = express();
    app.use((req, _, next) => {
        req.user = { directories };
        next();
    });
    app.use(router);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
});

test.each(['backgrounds', 'characters', 'User%20Avatars', 'assets', 'user/images', 'user/files', 'scripts/extensions/third-party'])('serves nested account files through /%s', async prefix => {
    const response = await fetch(`${base}/${prefix}/nested/sample%20file.txt`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('synthetic');
    const missing = await fetch(`${base}/${prefix}/nested/missing.txt`);
    expect(missing.status).toBe(404);
});
