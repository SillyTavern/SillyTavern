import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import encode from '../src/png/encode.js';

const parserUrl = new URL('../src/character-card-parser.js', import.meta.url).href;
const description = 'x'.repeat(10 * 1024 * 1024);
const payload = JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    name: 'Large Card',
    data: {
        name: 'Large Card',
        description,
    },
});

let tempDir;
let cardPath;

beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-character-card-parser-'));
    cardPath = path.join(tempDir, 'large-card.png');

    const encoded = Buffer.from(payload, 'utf8').toString('base64');
    const textChunk = Buffer.concat([
        Buffer.from('chara', 'latin1'),
        Buffer.from([0]),
        Buffer.from(encoded, 'latin1'),
    ]);
    const png = encode([
        { name: 'IHDR', data: new Uint8Array(13) },
        { name: 'tEXt', data: new Uint8Array(textChunk) },
        { name: 'IEND', data: new Uint8Array(0) },
    ]);
    fs.writeFileSync(cardPath, png);
});

afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('character card parser', () => {
    test('reads large PNG tEXt metadata within a constrained heap', () => {
        const readerPath = path.join(tempDir, 'read-card.mjs');
        fs.writeFileSync(readerPath, [
            'import fs from \'node:fs\';',
            `import { read } from ${JSON.stringify(parserUrl)};`,
            'const card = JSON.parse(read(fs.readFileSync(process.argv[2])));',
            'console.log(card.data.name, card.data.description.length);',
            '',
        ].join('\n'));

        const result = spawnSync(process.execPath, ['--max-old-space-size=256', readerPath, cardPath], {
            encoding: 'utf8',
            timeout: 30_000,
        });

        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe(`Large Card ${description.length}`);
    });
});
