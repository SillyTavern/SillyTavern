import { expect, test } from '@jest/globals';
import PNGtext from 'png-chunk-text';
import extract from 'png-chunks-extract';
import '../src/fetch-patch.js';
import { Jimp, JimpMime } from '../src/jimp.js';
import encode from '../src/png/encode.js';

test('decodes a PNG with a character card text chunk larger than 1 MiB before IDAT', async () => {
    const image = new Jimp({ width: 1, height: 1, color: 0x12345678 });
    const chunks = extract(await image.getBuffer(JimpMime.png));
    const card = JSON.stringify({ description: 'a'.repeat(1024 * 1024) });
    chunks.splice(1, 0, PNGtext.encode('chara', Buffer.from(card).toString('base64')));

    const decoded = await Jimp.read(Buffer.from(encode(chunks)));
    expect(decoded.getPixelColor(0, 0)).toBe(0x12345678);
});
