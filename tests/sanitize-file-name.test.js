import { fileURLToPath } from 'node:url';
import { describe, test, expect } from '@jest/globals';
import { sanitizeFileName, sanitizeSafeCharacterReplacements, setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { getCharacterChatsFolder } = await import('../src/endpoints/characters.js');

describe('sanitizeFileName', () => {
    test('keeps a plain name', () => {
        expect(sanitizeFileName('Seraphina')).toBe('Seraphina');
        expect(sanitizeFileName('Seraphina.png')).toBe('Seraphina.png');
    });

    test('removes characters that are not allowed in file names', () => {
        expect(sanitizeFileName('a/b:c?')).toBe('abc');
    });

    test('returns an empty string when nothing usable is left', () => {
        for (const value of ['', '.', '..', '...', '/', '?:*']) {
            expect(sanitizeFileName(value)).toBe('');
        }
    });

    test('returns an empty string for values that are not text', () => {
        for (const value of [undefined, null, 5, ['a'], { name: 'a' }]) {
            expect(sanitizeFileName(value)).toBe('');
        }
    });

    test('passes options to sanitize', () => {
        expect(sanitizeFileName('a:b', { replacement: sanitizeSafeCharacterReplacements })).toBe('a_b');
    });
});

describe('getCharacterChatsFolder', () => {
    test('returns the name without the extension', () => {
        expect(getCharacterChatsFolder('Seraphina.png')).toBe('Seraphina');
        expect(getCharacterChatsFolder('Seraphina1.png')).toBe('Seraphina1');
    });

    test('returns an empty string when the folder name is empty after sanitizing', () => {
        for (const value of ['', '.png', undefined]) {
            expect(getCharacterChatsFolder(value)).toBe('');
        }
    });

    test('returns an empty string when the file name changes when sanitized', () => {
        expect(getCharacterChatsFolder('a:b.png')).toBe('');
    });
});
