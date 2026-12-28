import express from 'express';
import { once } from 'node:events';
import { afterAll, beforeAll, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bodyParsers } from '../src/middleware/bodyParsers.js';
import multerMonkeyPatch, { getUploadMiddleware, removeUploadWhenDone } from '../src/middleware/multerMonkeyPatch.js';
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
    app.use(bodyParsers);
    app.use(getUploadMiddleware(path.join(root, 'uploads')));
    app.use(multerMonkeyPatch, removeUploadWhenDone);
    app.use((req, _, next) => {
        req.user = { directories };
        next();
    });
    app.use('/api/images', (await import('../src/endpoints/images.js')).router);
    app.post('/upload', (req, res) => res.json({ field: req.body.label, contents: fs.readFileSync(req.file.path, 'utf8') }));
    app.use(router);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
});

test('a bodyless POST can use the folder in the URL or report a missing folder', async () => {
    const response = await fetch(`${base}/api/images/list/empty`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
    const missing = await fetch(`${base}/api/images/list`, { method: 'POST' });
    expect(missing.status).toBe(400);
});

test('parsed fields survive JSON, form and multipart requests', async () => {
    const json = await fetch(`${base}/api/images/list`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: 'json' }),
    });
    expect(json.status).toBe(200);
    const form = await fetch(`${base}/api/images/list`, { method: 'POST', body: new URLSearchParams({ folder: 'form' }) });
    expect(form.status).toBe(200);
    const body = new FormData();
    body.append('label', 'example');
    body.append('avatar', new Blob(['synthetic file']), 'sample.txt');
    const upload = await fetch(`${base}/upload`, { method: 'POST', body });
    expect(upload.status).toBe(200);
    expect(await upload.json()).toEqual({ field: 'example', contents: 'synthetic file' });
});

test.each(['backgrounds', 'characters', 'User%20Avatars', 'assets', 'user/images', 'user/files', 'scripts/extensions/third-party'])('serves nested account files through /%s', async prefix => {
    const response = await fetch(`${base}/${prefix}/nested/sample%20file.txt`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('synthetic');
    const missing = await fetch(`${base}/${prefix}/nested/missing.txt`);
    expect(missing.status).toBe(404);
});
