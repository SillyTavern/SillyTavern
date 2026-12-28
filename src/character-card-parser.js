import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';

const zlibCrc32 = typeof zlib.crc32 === 'function' ? zlib.crc32 : null;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const CHUNK_OVERHEAD = 12; // 4 bytes length + 4 bytes type + 4 bytes CRC
const TEXT_CHUNK_NAME = 'tEXt';

/**
 * Computes a CRC-32 checksum of a buffer.
 * Prefers the native `zlib.crc32` (Node >= 20.15 / 22.2) and falls back to a
 * table-driven IEEE implementation on older runtimes.
 * @param {Buffer} buffer Input buffer
 * @param {number} [seed] Optional running CRC value to continue from
 * @returns {number} Unsigned 32-bit CRC
 */
const crc32 = (() => {
    if (typeof zlibCrc32 === 'function') {
        return (buffer, seed) => (seed === undefined ? zlibCrc32(buffer) : zlibCrc32(buffer, seed)) >>> 0;
    }

    const table = new Int32Array(256);

    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c;
    }

    return (buffer, seed = 0) => {
        let crc = (seed ^ -1) | 0;
        for (let i = 0; i < buffer.length; i++) {
            crc = table[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8);
        }
        return (crc ^ -1) >>> 0;
    };
})();

/**
 * Validates the 8-byte PNG signature, throwing the same errors the previously used
 * `png-chunks-extract` package produced.
 * @param {Buffer} image PNG image buffer
 */
function assertPngSignature(image) {
    if (image[0] !== 0x89) throw new Error('Invalid .png file header');
    if (image[1] !== 0x50) throw new Error('Invalid .png file header');
    if (image[2] !== 0x4E) throw new Error('Invalid .png file header');
    if (image[3] !== 0x47) throw new Error('Invalid .png file header');
    if (image[4] !== 0x0D) throw new Error('Invalid .png file header: possibly caused by DOS-Unix line ending conversion?');
    if (image[5] !== 0x0A) throw new Error('Invalid .png file header: possibly caused by DOS-Unix line ending conversion?');
    if (image[6] !== 0x1A) throw new Error('Invalid .png file header');
    if (image[7] !== 0x0A) throw new Error('Invalid .png file header: possibly caused by DOS-Unix line ending conversion?');
}

/**
 * Reads a big-endian uint32, treating out-of-range bytes as zeros (matching the
 * undefined-byte behavior of the previous extractor on truncated input).
 * @param {Buffer} image PNG image buffer
 * @param {number} offset Byte offset
 * @returns {number} Unsigned 32-bit value
 */
function readUInt32Safe(image, offset) {
    let value = 0;
    for (let i = 0; i < 4; i++) {
        value = (value * 256) + (image[offset + i] ?? 0);
    }
    return value >>> 0;
}

/**
 * Reproduces the "CRC ... do not match" error the previous extractor raised for
 * chunks that are cut off by the end of the file.
 * @param {Buffer} image PNG image buffer
 * @param {number} start Byte offset of the chunk length field
 * @param {number} dataLength Declared chunk payload length
 * @param {string} name Chunk type name (possibly empty)
 */
function throwTruncatedChunkError(image, start, dataLength, name) {
    const total = 4 + dataLength;
    const available = Math.max(0, Math.min(total, image.length - start));
    const crcMessage = 'CRC values for ' + name + ' header do not match, PNG file is likely corrupted';

    // Guard against absurd declared lengths in corrupted files: never allocate more
    // than the bytes actually present in the file.
    if (total > available) {
        throw new Error(crcMessage);
    }

    const padded = Buffer.alloc(total);

    if (available > 0) {
        image.copy(padded, 0, start, start + available);
    }

    const expected = readUInt32Safe(image, start + total);

    if ((crc32(padded) >>> 0) === expected) {
        return;
    }

    throw new Error(crcMessage);
}

/**
 * Iterates over the chunks of a PNG buffer without copying chunk payloads.
 * Each yielded chunk references the original buffer via `subarray`.
 * CRCs are validated by default (matching the previous extractor's strictness).
 * @param {Buffer} image PNG image buffer
 * @param {{ verifyCrc?: boolean }} [options] Set `verifyCrc: false` to skip CRC checks
 * @yields {{ name: string, typeOffset: number, dataStart: number, dataEnd: number, end: number, start: number }}
 */
function* scanChunks(image, options = {}) {
    const verifyCrc = options.verifyCrc !== false;

    assertPngSignature(toBuffer(image));

    const length = image.length;
    let index = 8;
    let first = true;
    let ended = false;

    // A PNG with just the signature and an IEND chunk is 20 bytes; allow IEND
    // even when the trailing CRC bytes are truncated/omitted.
    while (index < length) {
        const start = index;
        const dataLength = readUInt32Safe(image, index);
        const typeOffset = index + 4;
        const dataStart = typeOffset + 4;
        const dataEnd = dataStart + dataLength;

        if (dataEnd > length) {
            // Truncated file: the previous extractor treated missing bytes as zeros,
            // which (almost) always surfaced as a CRC mismatch. Mirror that behavior.
            throwTruncatedChunkError(image, start, dataLength, image.toString('latin1', Math.min(typeOffset, length), Math.min(dataStart, length)));
        }

        const name = image.toString('latin1', typeOffset, dataStart);

        if (first && name !== 'IHDR') {
            throw new Error('IHDR header missing');
        }
        first = false;

        if (name === 'IEND') {
            // The IEND CRC is not needed; tolerate a missing one like the old extractor did.
            ended = true;
            yield { name, start, typeOffset, dataStart, dataEnd, end: Math.min(dataEnd + 4, length) };
            break;
        }

        if (dataEnd + 4 > length) {
            throwTruncatedChunkError(image, start, dataLength, name);
        }

        if (verifyCrc) {
            const expected = image.readUInt32BE(dataEnd);
            if (expected !== (crc32(image.subarray(typeOffset, dataEnd)) >>> 0)) {
                throw new Error(
                    'CRC values for ' + name + ' header do not match, PNG file is likely corrupted',
                );
            }
        }

        yield { name, start, typeOffset, dataStart, dataEnd, end: dataEnd + 4 };
        index = dataEnd + 4;
    }

    if (!ended) {
        throw new Error('.png file ended prematurely: no IEND header was found');
    }
}

/**
 * Extracts the keyword and text payload of a `tEXt` chunk.
 * The keyword is NUL-terminated Latin-1 text; everything after it is the text.
 * @param {Buffer} image PNG image buffer
 * @param {{ dataStart: number, dataEnd: number }} chunk Chunk bounds
 * @returns {{ keyword: string, text: string }}
 */
function decodeTextChunk(image, chunk) {
    const payload = image.subarray(chunk.dataStart, chunk.dataEnd);
    const separator = payload.indexOf(0);
    const hasSeparator = separator !== -1;

    if (hasSeparator && payload.indexOf(0, separator + 1) !== -1) {
        throw new Error('Invalid NULL character found. 0x00 character is not permitted in tEXt content');
    }

    const keyword = payload.toString('latin1', 0, hasSeparator ? separator : payload.length);
    const text = hasSeparator ? payload.toString('latin1', separator + 1, payload.length) : '';

    return { keyword, text };
}

/**
 * Normalizes a Buffer-like input into a Buffer without copying when possible.
 * @param {Buffer|Uint8Array} image PNG image buffer
 * @returns {Buffer}
 */
function toBuffer(image) {
    return Buffer.isBuffer(image) ? image : Buffer.from(image.buffer, image.byteOffset, image.byteLength);
}

/**
 * Builds a complete PNG chunk (length + type + data + CRC).
 * @param {string} name 4-character chunk type
 * @param {Buffer} data Chunk payload
 * @returns {Buffer} Encoded chunk
 */
function encodeChunk(name, data) {
    const typeBytes = Buffer.from(name, 'latin1');
    const chunk = Buffer.allocUnsafe(CHUNK_OVERHEAD + data.length);

    chunk.writeUInt32BE(data.length, 0);
    typeBytes.copy(chunk, 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(data, crc32(typeBytes)) >>> 0, 8 + data.length);

    return chunk;
}

/**
 * Encodes a `tEXt` chunk. Payloads are expected to be Latin-1 (base64 is ASCII-safe).
 * @param {string} keyword tEXt keyword (e.g. `chara`)
 * @param {string} content tEXt content
 * @returns {Buffer} Encoded tEXt chunk
 */
function encodeTextChunk(keyword, content) {
    if (keyword.length >= 80) {
        throw new Error('Keyword "' + keyword + '" is longer than the 79-character limit imposed by the PNG specification');
    }

    const keywordBytes = Buffer.from(keyword, 'latin1');
    const contentBytes = Buffer.from(content, 'latin1');
    const data = Buffer.allocUnsafe(keywordBytes.length + 1 + contentBytes.length);

    keywordBytes.copy(data, 0);
    data[keywordBytes.length] = 0;
    contentBytes.copy(data, keywordBytes.length + 1);

    return encodeChunk(TEXT_CHUNK_NAME, data);
}

/**
 * Writes Character metadata to a PNG image buffer.
 * Writes both 'chara' and 'ccv3' chunks (V3 data is derived from the provided JSON).
 * All untouched chunks keep their original bytes (including CRC).
 * @param {Buffer} image PNG image buffer
 * @param {string} data Character data to write
 * @returns {Buffer} PNG image buffer with metadata
 */
export const write = (image, data) => {
    image = toBuffer(image);
    const parts = [PNG_SIGNATURE];
    let iendChunk = null;

    for (const chunk of scanChunks(image)) {
        if (chunk.name === 'IEND') {
            iendChunk = image.subarray(chunk.start, chunk.end);
            continue;
        }

        // Drop existing character tEXt chunks; keep everything else byte-for-byte.
        if (chunk.name === TEXT_CHUNK_NAME) {
            const { keyword } = decodeTextChunk(image, chunk);
            const lowerKeyword = keyword.toLowerCase();
            if (lowerKeyword === 'chara' || lowerKeyword === 'ccv3') {
                continue;
            }
        }

        parts.push(image.subarray(chunk.start, chunk.end));
    }

    if (!iendChunk) {
        throw new Error('.png file ended prematurely: no IEND header was found');
    }

    // Add new v2 chunk before the IEND chunk
    const base64EncodedData = Buffer.from(data, 'utf8').toString('base64');
    parts.push(encodeTextChunk('chara', base64EncodedData));

    // Try adding v3 chunk before the IEND chunk
    try {
        //change v2 format to v3
        const v3Data = JSON.parse(data);
        v3Data.spec = 'chara_card_v3';
        v3Data.spec_version = '3.0';

        const v3EncodedData = Buffer.from(JSON.stringify(v3Data), 'utf8').toString('base64');
        parts.push(encodeTextChunk('ccv3', v3EncodedData));
    } catch (error) {
        // Ignore errors when adding v3 chunk
    }

    parts.push(iendChunk);

    return Buffer.concat(parts);
};

/**
 * Reads Character metadata from a PNG image buffer.
 * Supports both V2 (chara) and V3 (ccv3). V3 (ccv3) takes precedence.
 * @param {Buffer} image PNG image buffer
 * @returns {string} Character data
 */
export const read = (image) => {
    image = toBuffer(image);
    let ccv3Data;
    let charaData;
    let textChunkCount = 0;

    for (const chunk of scanChunks(image)) {
        if (chunk.name !== TEXT_CHUNK_NAME) {
            continue;
        }

        textChunkCount++;
        const { keyword, text } = decodeTextChunk(image, chunk);

        switch (keyword.toLowerCase()) {
            case 'ccv3':
                if (ccv3Data === undefined) ccv3Data = text;
                break;
            case 'chara':
                if (charaData === undefined) charaData = text;
                break;
        }
    }

    if (textChunkCount === 0) {
        console.error('PNG metadata does not contain any text chunks.');
        throw new Error('No PNG metadata.');
    }

    if (ccv3Data !== undefined) {
        return Buffer.from(ccv3Data, 'base64').toString('utf8');
    }

    if (charaData !== undefined) {
        return Buffer.from(charaData, 'base64').toString('utf8');
    }

    console.error('PNG metadata does not contain any character data.');
    throw new Error('No PNG metadata.');
};

/**
 * Parses a card image and returns the character metadata.
 * @param {string} cardUrl Path to the card image
 * @param {string} format File format
 * @returns {Promise<string>} Character data
 */
export const parse = async (cardUrl, format) => {
    let fileFormat = format === undefined ? 'png' : format;

    switch (fileFormat) {
        case 'png': {
            const buffer = await fs.promises.readFile(cardUrl);
            return read(buffer);
        }
    }

    throw new Error('Unsupported format');
};