import { describe, expect, test } from '@jest/globals';
import archiver from 'archiver';

import { extractFilesFromZipBuffer } from '../src/util.js';

/**
 * Builds an in-memory ZIP archive.
 * @param {Record<string, string>} entries File name to text content.
 * @returns {Promise<Buffer>} The archive bytes.
 */
function buildZip(entries) {
    return new Promise((resolve, reject) => {
        const archive = archiver('zip', { zlib: { level: 9 } });
        const chunks = [];
        archive.on('data', chunk => chunks.push(chunk));
        archive.on('error', reject);
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        for (const [name, content] of Object.entries(entries)) {
            archive.append(content, { name });
        }
        archive.finalize();
    });
}

describe('extractFilesFromZipBuffer', () => {
    test('extracts every named entry and normalizes the target path', async () => {
        const archive = await buildZip({
            'a.txt': 'A',
            'b.txt': 'B',
            'nested/c.txt': 'C',
            'unrelated.txt': 'D',
        });

        const files = await extractFilesFromZipBuffer(archive, ['a.txt', './b.txt', 'nested/c.txt']);

        expect([...files.keys()].sort()).toEqual(['a.txt', 'b.txt', 'nested/c.txt']);
        expect(files.get('a.txt').toString()).toBe('A');
        expect(files.get('b.txt').toString()).toBe('B');
        expect(files.get('nested/c.txt').toString()).toBe('C');
    });

    test('refuses traversal targets and an empty target list', async () => {
        const archive = await buildZip({ 'a.txt': 'A' });
        const files = await extractFilesFromZipBuffer(archive, ['../escape.txt', 'a.txt']);
        expect([...files.keys()]).toEqual(['a.txt']);
        expect((await extractFilesFromZipBuffer(archive, [])).size).toBe(0);
    });
});
