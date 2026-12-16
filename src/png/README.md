# png

## Overview
Minimal PNG chunk encoder utility used to serialize PNG metadata chunks (such as character card data) back into a binary PNG buffer.

## Interface
- `[encode.js:encode]`: Default export `encode(chunks: Array<{ name: string; data: Uint8Array }>): Uint8Array`.

## Invariants
- `[encode.js:encode]`: Writes the 8-byte PNG signature `[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]` at bytes `0..7` of the returned `Uint8Array`.
- `[encode.js:encode]`: Allocates `8 + sum(12 + chunk.data.length)` bytes total (4-byte length, 4-byte chunk type, `data` payload, 4-byte CRC32 per chunk).
- `[encode.js:encode]`: Reads the first 4 characters of `chunk.name` via `charCodeAt(0..3)` and encodes chunk length (`uint32[0]`) and CRC32 (`int32[0]`) in big-endian byte order (`uint8[3..0]`).
- `[encode.js:encode]`: Computes each chunk's CRC32 as `crc32(data, crc32(new Uint8Array(nameChars)))`.

## Side Effects
- None

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
