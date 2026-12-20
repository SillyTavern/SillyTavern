import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { resolveFileInDirectory } from '../src/util.js';

describe('resolveFileInDirectory', () => {
    let base;
    let extension;
    let elsewhere;

    beforeAll(() => {
        base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'st-resolve-')));
        extension = path.join(base, 'extensions', 'example');
        elsewhere = path.join(base, 'elsewhere');
        fs.mkdirSync(path.join(extension, 'lib'), { recursive: true });
        fs.mkdirSync(elsewhere);
        fs.writeFileSync(path.join(extension, 'index.js'), '');
        fs.writeFileSync(path.join(extension, 'lib', 'helper.js'), '');
        fs.writeFileSync(path.join(elsewhere, 'other.js'), '');
        // Junctions need no extra rights on Windows and are plain directory links elsewhere
        fs.symlinkSync(path.join(extension, 'lib'), path.join(extension, 'alias'), 'junction');
        fs.symlinkSync(elsewhere, path.join(extension, 'outside'), 'junction');
        fs.symlinkSync(extension, path.join(base, 'extensions', 'linked'), 'junction');
    });

    afterAll(() => {
        fs.rmSync(base, { recursive: true, force: true });
    });

    test('resolves a file of the directory', () => {
        expect(resolveFileInDirectory(extension, 'index.js')).toEqual({ root: extension, file: 'index.js' });
        expect(resolveFileInDirectory(extension, path.join('lib', 'helper.js'))).toEqual({ root: extension, file: path.join('lib', 'helper.js') });
    });

    test('follows a link that stays inside the directory', () => {
        expect(resolveFileInDirectory(extension, path.join('alias', 'helper.js'))).toEqual({ root: extension, file: path.join('lib', 'helper.js') });
    });

    test('works for a directory that is linked from elsewhere', () => {
        expect(resolveFileInDirectory(path.join(base, 'extensions', 'linked'), 'index.js')).toEqual({ root: extension, file: 'index.js' });
    });

    test('returns null for a missing file', () => {
        expect(resolveFileInDirectory(extension, 'missing.js')).toBeNull();
        expect(resolveFileInDirectory(path.join(base, 'missing'), 'index.js')).toBeNull();
    });

    test('returns null for a file whose real location is not inside the directory', () => {
        expect(resolveFileInDirectory(extension, path.join('..', '..', 'elsewhere', 'other.js'))).toBeNull();
        expect(resolveFileInDirectory(extension, path.join('outside', 'other.js'))).toBeNull();
    });
});
