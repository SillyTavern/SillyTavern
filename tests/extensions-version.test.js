import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';

// Read by the server modules. This avoids the need for a config.yaml
process.env.SILLYTAVERN_GIT_BACKEND = 'auto';
process.env.SILLYTAVERN_EXTENSIONS_ENABLED = 'true';

// Every test runs Git several times, which is slow on Windows
jest.setTimeout(30_000);

const repoRoot = path.resolve(fileURLToPath(import.meta.url), '..', '..');
const originalCwd = process.cwd();

describe('updates of extensions', () => {
    /** @type {import('node:http').Server} */
    let server;
    let directory;
    let remote;

    const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
    const commit = (cwd, file) => {
        fs.writeFileSync(path.join(cwd, file), file);
        git(cwd, 'add', '--all');
        git(cwd, 'commit', '--quiet', '--message', file);
    };
    const clone = name => {
        git(directory, 'clone', '--quiet', remote, name);
        return path.join(directory, name);
    };
    const post = async (route, extensionName) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ extensionName }),
        });
        return { status: response.status, ...response.ok ? await response.json() : {} };
    };

    beforeAll(async () => {
        process.chdir(repoRoot);
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'st-extensions-'));
        remote = path.join(directory, 'remote');
        fs.mkdirSync(remote);
        git(remote, 'init', '--quiet', '--initial-branch', 'main');
        commit(remote, 'first');

        const { default: express } = await import('express');
        const { router } = await import('../src/endpoints/extensions.js');
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { profile: { handle: 'test-user' }, directories: { extensions: directory } };
            next();
        });
        app.use(router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(directory, { recursive: true, force: true });
        process.chdir(originalCwd);
    });

    test('finds and installs new commits', async () => {
        const extension = clone('behind');
        commit(remote, 'second');
        expect(await post('/version', 'behind')).toMatchObject({ status: 200, currentBranchName: 'main', isUpToDate: false });
        expect(await post('/update', 'behind')).toMatchObject({ status: 200, isUpToDate: false, shortCommitHash: git(remote, 'rev-parse', 'HEAD').slice(0, 7) });
        expect(fs.existsSync(path.join(extension, 'second'))).toBe(true);
        expect(await post('/version', 'behind')).toMatchObject({ isUpToDate: true });
    });

    test('does not take own commits for an update', async () => {
        const extension = clone('ahead');
        commit(extension, 'mine');
        expect(await post('/version', 'ahead')).toMatchObject({ status: 200, isUpToDate: true });
        expect(await post('/update', 'ahead')).toMatchObject({ status: 200, isUpToDate: true });
    });

    test.each([
        ['a branch that was not pushed', extension => git(extension, 'switch', '--quiet', '--create', 'feature/new'), 'feature/new'],
        ['a checked out commit', extension => git(extension, 'checkout', '--quiet', '--detach'), expect.any(String)],
        ['a repository without a remote', extension => git(extension, 'remote', 'remove', 'origin'), 'main'],
    ])('has no update and no error for %s', async (_title, prepare, currentBranchName) => {
        const name = `development-${fs.readdirSync(directory).length}`;
        const extension = clone(name);
        prepare(extension);
        const currentCommitHash = git(extension, 'rev-parse', 'HEAD');
        expect(await post('/version', name)).toMatchObject({ status: 200, currentBranchName, currentCommitHash, isUpToDate: true });
        expect(await post('/update', name)).toMatchObject({ status: 200, isUpToDate: true });
    });

    test('reports a remote that does not answer', async () => {
        git(clone('unreachable'), 'remote', 'set-url', 'origin', path.join(directory, 'missing'));
        expect(await post('/version', 'unreachable')).toEqual({ status: 500 });
    });
});
