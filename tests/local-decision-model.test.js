import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { LocalDecisionModel, LocalModelError } from '../src/local-decision-model.js';

/** Stands in for llama-server: the same arguments, key and routes */
const PROGRAM = `
const http = require('node:http');
const get = name => process.argv[process.argv.indexOf(name) + 1];
const gpu = process.env.TEST_GPU;
if (process.argv.includes('--list-devices')) { console.log('Available devices:' + (gpu === 'none' ? '' : '\\n  Vulkan0: Test GPU (8192 MiB, 8000 MiB free)')); process.exit(0); }
const usesGpu = !process.argv.includes('--device');
if (usesGpu && gpu === 'crash') process.exit(5);
const answers = { rain: { type: 'noul', noul: gpu === 'wrong' ? NaN : 0.9 }, place: { type: 'choice', choice: 'roof' } };
if (require('node:fs').readFileSync(get('--model'), 'utf8') === 'broken model') { console.error('bad file'); process.exit(3); }
http.createServer((request, response) => {
    if (request.url === '/health') return response.end('{}');
    if (request.url === '/v1/systemone' && process.env.TEST_HANG) return;
    if (request.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY) { response.statusCode = 401; return response.end('{}'); }
    let body = '';
    request.on('data', x => body += x).on('end', () => response.end(JSON.stringify({ pid: process.pid, usesGpu, answers, asked: JSON.parse(body) })));
}).listen(Number(get('--port')), get('--host'));
`;

const sha256 = data => createHash('sha256').update(data).digest('hex');
const isAlive = pid => {
    try {
        return process.kill(pid, 0);
    } catch {
        return false;
    }
};

// Most tests start processes, which is slow while the other test files run.
jest.setTimeout(20000);

describe('LocalDecisionModel', () => {
    let root;
    let directory;
    let server;
    let base;
    let archive;
    /** @type {Record<string, (response: http.ServerResponse) => void>} */
    let files;
    const models = [];

    const describeFile = (name, data) => ({ url: `${base}/${name}`, size: data.length, sha256: sha256(data) });
    const create = (options = {}) => {
        const model = new LocalDecisionModel(directory, {
            build: describeFile('build', archive),
            model: { id: 'test-model', ...describeFile('model', Buffer.from('model')) },
            getCommand: program => [process.execPath, program],
            ...options,
        });
        models.push(model);
        return model;
    };
    const ask = async (model, body = { questions: {} }, options = {}) => JSON.parse((await model.ask(body, new AbortController().signal, options)).text);

    beforeAll(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-local-model-'));
        const content = path.join(root, 'content', 'llama');
        fs.mkdirSync(content, { recursive: true });
        fs.writeFileSync(path.join(content, 'llama-server'), PROGRAM);
        execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-czf', path.join(root, 'build.tar.gz'), '-C', path.join(root, 'content'), '.'], { windowsHide: true });
        archive = fs.readFileSync(path.join(root, 'build.tar.gz'));
        server = http.createServer((request, response) => files[request.url.slice(1)](response));
        base = `http://127.0.0.1:${await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))}`;
    });

    beforeEach(() => {
        directory = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'model');
        files = { build: response => response.end(archive), model: response => response.end('model') };
        for (const method of ['log', 'error']) jest.spyOn(console, method).mockImplementation(() => { });
    });

    afterEach(async () => {
        await Promise.all(models.splice(0).map(x => x.remove()));
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
    });

    test('downloads, answers, and deletes everything again', async () => {
        const model = create();
        expect(await model.getStatus()).toMatchObject({ supported: true, installed: false, running: false, diskSize: 0, downloadSize: archive.length + 5, progress: null, error: null });

        await model.install();
        const installed = await model.getStatus();
        expect(installed).toMatchObject({ installed: true, running: false, error: null });
        expect(installed.diskSize).toBeGreaterThan(5);

        const question = { questions: { q0: { type: 'noul', instructions: 'Is it raining?' } } };
        const { asked, pid } = await ask(model, question);
        expect(asked).toEqual(question);
        expect((await ask(model)).pid).toBe(pid);
        expect((await model.getStatus()).running).toBe(true);

        await model.remove();
        expect(isAlive(pid)).toBe(false);
        expect(fs.existsSync(directory)).toBe(false);
        expect(await model.getStatus()).toMatchObject({ installed: false, running: false, diskSize: 0 });
    });

    test('is still installed after a restart, but not for another version', async () => {
        await create().install();
        expect((await create().getStatus()).installed).toBe(true);
        const newer = create({ model: { id: 'newer', ...describeFile('model', Buffer.from('other')) } });
        const status = await newer.getStatus();
        expect(status.installed).toBe(false);
        // The old files still take up space, and can be deleted
        expect(status.diskSize).toBeGreaterThan(0);
    });

    test('refuses a file with a wrong checksum and leaves nothing behind', async () => {
        files.model = response => response.end('other');
        const model = create();
        await model.install();
        expect(await model.getStatus()).toMatchObject({ installed: false, diskSize: 0, error: 'Download failed: wrong checksum.' });

        files.model = response => response.end('model');
        await model.install();
        expect(await model.getStatus()).toMatchObject({ installed: true, error: null });
    });

    test('says why the download failed', async () => {
        files.build = response => { response.statusCode = 404; response.end(); };
        const model = create();
        await model.install();
        expect((await model.getStatus()).error).toBe('Download failed: 127.0.0.1 answered with 404.');
    });

    test('deleting cancels a running download', async () => {
        let reached;
        const started = new Promise(resolve => { reached = resolve; });
        files.model = response => { response.write('mo'); reached(); };
        const model = create();
        const installation = model.install();
        await started;
        expect((await model.getStatus()).progress).toMatchObject({ total: archive.length + 5 });
        await expect(model.ask({}, new AbortController().signal)).rejects.toThrow('The local model is not downloaded.');
        await model.remove();
        await installation;
        expect(await model.getStatus()).toMatchObject({ installed: false, progress: null, diskSize: 0, error: null });
    });

    test('deleting while it starts ends it', async () => {
        const model = create();
        await model.install();
        const answer = ask(model).catch(error => error);
        await model.remove();
        expect(await answer).toBeInstanceOf(LocalModelError);
        expect(fs.existsSync(directory)).toBe(false);
    });

    test('deleting ends an open question', async () => {
        process.env.TEST_HANG = '1';
        try {
            const model = create();
            await model.install();
            const answer = ask(model).catch(error => error);
            while (!(await model.getStatus()).running) await new Promise(resolve => setTimeout(resolve, 10));
            await new Promise(resolve => setTimeout(resolve, 500));
            await model.remove();
            expect(await answer).toMatchObject({ status: 409 });
        } finally {
            delete process.env.TEST_HANG;
        }
    });

    test('tells if there is little memory', async () => {
        expect(await create({ memory: 4e9 }).getStatus()).toMatchObject({ memory: 4e9, lowMemory: true });
        expect(await create({ memory: 8.2e9 }).getStatus()).toMatchObject({ lowMemory: false });
    });

    test('is unloaded when it is not used, and loaded again', async () => {
        const model = create({ idleTimeout: 50 });
        await model.install();
        const { pid } = await ask(model);
        await new Promise(resolve => {
            const timer = setInterval(() => { if (!isAlive(pid)) resolve(clearInterval(timer)); }, 20);
        });
        expect((await model.getStatus()).running).toBe(false);
        expect((await ask(model)).pid).not.toBe(pid);
    });

    test('tells that it is loading until it can answer, or has failed', async () => {
        const model = create();
        await model.install();
        expect(await model.getStatus()).toMatchObject({ running: false, loading: false });
        const answer = ask(model);
        expect(await model.getStatus()).toMatchObject({ running: true, loading: true });
        await answer;
        expect(await model.getStatus()).toMatchObject({ running: true, loading: false });
    });

    test('reports a model that does not start, and tries again next time', async () => {
        const data = Buffer.from('broken model');
        files.model = response => response.end(data);
        const model = create({ model: { id: 'broken', ...describeFile('model', data) } });
        await model.install();
        for (let i = 0; i < 2; i++) {
            await expect(ask(model)).rejects.toThrow('Could not start the local model.');
        }
        expect(await model.getStatus()).toMatchObject({ running: false, loading: false });
    });

    describe('with a build that can use a GPU', () => {
        const createWithGpu = async () => {
            const model = create({ build: { ...describeFile('build', archive), hasGpu: true } });
            await model.install();
            return model;
        };

        afterEach(() => {
            delete process.env.TEST_GPU;
        });

        test('uses it, and loads the model again when this is changed', async () => {
            process.env.TEST_GPU = 'ok';
            const model = await createWithGpu();
            const first = await ask(model);
            expect(first.usesGpu).toBe(true);
            expect((await ask(model)).pid).toBe(first.pid);
            expect((await ask(model, undefined, { useGpu: false })).usesGpu).toBe(false);
            expect(isAlive(first.pid)).toBe(false);
            expect((await ask(model)).usesGpu).toBe(true);
            expect(await model.getStatus()).toMatchObject({ hasGpu: true, gpuFailed: false });
        });

        test.each(['none', 'crash', 'wrong'])('runs without it if it does not work: %s', async problem => {
            process.env.TEST_GPU = problem;
            jest.spyOn(console, 'warn').mockImplementation(() => { });
            const model = await createWithGpu();
            const first = await ask(model);
            expect(first.usesGpu).toBe(false);
            expect(await model.getStatus()).toMatchObject({ loading: false, gpuFailed: true });
            expect((await ask(model)).pid).toBe(first.pid);

            process.env.TEST_GPU = 'ok';
            await ask(model, undefined, { useGpu: false });
            expect((await ask(model)).usesGpu).toBe(true);
        });
    });

    test('has no build for some systems', async () => {
        const model = create({ build: null });
        expect((await model.getStatus()).supported).toBe(false);
        await expect(model.install()).rejects.toMatchObject({ status: 400 });
    });
});
