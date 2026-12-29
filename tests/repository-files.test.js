import { describe, test, expect } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYMBOLIC_LINK_MODE = '120000';

describe('Files in the repository', () => {
    // Git stops an update halfway on systems that do not allow creating symbolic links.
    test('contain no symbolic links', () => {
        const files = execFileSync('git', ['ls-files', '--stage'], { cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        const links = files.split('\n').filter(line => line.startsWith(SYMBOLIC_LINK_MODE)).map(line => line.split('\t')[1]);

        expect(files).not.toBe('');
        expect(links).toEqual([]);
    });
});
