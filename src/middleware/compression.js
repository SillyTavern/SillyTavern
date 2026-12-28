import zlib from 'node:zlib';

import compressible from 'compressible';
import onHeaders from 'on-headers';
import vary from 'vary';

/**
 * @typedef {object} CompressionOptions
 * @property {boolean} [enabled] Whether response compression is enabled
 * @property {number} [threshold] Minimum payload size in bytes to trigger compression
 * @property {number} [zstdLevel] zstd compression level (1 = fastest, 22 = best)
 * @property {number} [gzipLevel] gzip/deflate compression level (1 = fastest, 9 = best)
 * @property {number} [brotliQuality] brotli quality (0 = fastest, 11 = best)
 */

const cacheControlNoTransformRegExp = /(?:^|,)\s*?no-transform\s*?(?:,|$)/;
const ZSTD_FLUSH_KIND = zlib.constants.ZSTD_e_flush ?? 1;
const hasZstd = typeof zlib.createZstdCompress === 'function';
const hasBrotli = typeof zlib.createBrotliCompress === 'function';

/**
 * Preferred encodings, most preferred first. zstd is chosen over brotli
 * because it is an order of magnitude faster to compress at a similar ratio.
 */
const PREFERRED_ENCODINGS = [
    ...(hasZstd ? ['zstd'] : []),
    ...(hasBrotli ? ['br'] : []),
    'gzip',
    'deflate',
];

/**
 * Parses an Accept-Encoding header into a map of encoding => quality.
 * @param {string|undefined} header Accept-Encoding header value
 * @returns {Map<string, number>} Map of encoding to quality
 */
function parseAcceptEncoding(header) {
    const accepted = new Map();

    if (!header || typeof header !== 'string') {
        return accepted;
    }

    for (const part of header.split(',')) {
        const [rawName, ...params] = part.trim().toLowerCase().split(';');
        const name = rawName.trim();
        if (!name) {
            continue;
        }

        let quality = 1;
        for (const param of params) {
            const [key, value] = param.trim().split('=');
            if (key === 'q') {
                const parsed = Number.parseFloat(value);
                quality = Number.isFinite(parsed) ? parsed : 1;
            }
        }

        accepted.set(name, quality);
    }

    return accepted;
}

/**
 * Picks the best supported encoding for the given request.
 * @param {import('express').Request} request Express request
 * @returns {string|null} Chosen encoding or null for identity
 */
function negotiateEncoding(request) {
    const accepted = parseAcceptEncoding(request.headers['accept-encoding']);
    if (accepted.size === 0) {
        return null;
    }

    let best = null;
    let bestQuality = 0;

    for (const name of PREFERRED_ENCODINGS) {
        const quality = accepted.get(name) ?? accepted.get('*') ?? 0;
        if (quality > 0 && quality > bestQuality) {
            best = name;
            bestQuality = quality;
        }
    }

    return best;
}

/**
 * Checks whether the response body should not be transformed.
 * @param {import('express').Response} response Express response
 * @returns {boolean} True if the response may be compressed
 */
function shouldTransform(response) {
    const cacheControl = response.getHeader('Cache-Control');
    return !cacheControl || !cacheControlNoTransformRegExp.test(String(cacheControl));
}

/**
 * Converts a chunk to a Buffer.
 * @param {string|Buffer|Uint8Array} chunk Response chunk
 * @param {BufferEncoding} [encoding] Chunk encoding
 * @returns {Buffer} Chunk as a Buffer
 */
function toBuffer(chunk, encoding) {
    if (Buffer.isBuffer(chunk)) {
        return chunk;
    }
    if (typeof chunk === 'string') {
        return Buffer.from(chunk, encoding);
    }
    return Buffer.from(chunk);
}

/**
 * Gets the length of a chunk in bytes.
 * @param {string|Buffer|Uint8Array|undefined} chunk Response chunk
 * @param {BufferEncoding} [encoding] Chunk encoding
 * @returns {number} Chunk length
 */
function chunkLength(chunk, encoding) {
    if (!chunk) {
        return 0;
    }
    return Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk, encoding);
}

/**
 * Creates a compression stream for the given encoding.
 * @param {string} encoding Chosen content encoding
 * @param {Required<Pick<CompressionOptions, 'zstdLevel'|'gzipLevel'|'brotliQuality'>>} options Compression options
 * @returns {import('node:zlib').Zlib} Compression stream
 */
function createCompressionStream(encoding, options) {
    switch (encoding) {
        case 'zstd':
            return zlib.createZstdCompress({
                params: {
                    [zlib.constants.ZSTD_c_compressionLevel]: options.zstdLevel,
                },
            });
        case 'br':
            return zlib.createBrotliCompress({
                params: {
                    [zlib.constants.BROTLI_PARAM_QUALITY]: options.brotliQuality,
                },
            });
        case 'gzip':
            return zlib.createGzip({ level: options.gzipLevel });
        case 'deflate':
            return zlib.createDeflate({ level: options.gzipLevel });
        default:
            throw new Error(`Unsupported encoding: ${encoding}`);
    }
}

/**
 * Compresses responses with zstd (preferred), brotli, gzip or deflate,
 * depending on what the client accepts. Replaces the `compression` package
 * so that a single negotiation happens and no double compression can occur.
 * @param {CompressionOptions} [options] Compression options
 * @returns {import('express').RequestHandler} Express middleware
 */
export default function compressionMiddleware(options = {}) {
    const settings = {
        enabled: options.enabled !== false,
        threshold: Number.isFinite(options.threshold) ? Number(options.threshold) : 1024,
        zstdLevel: Number.isFinite(options.zstdLevel) ? Number(options.zstdLevel) : 3,
        gzipLevel: Number.isFinite(options.gzipLevel) ? Number(options.gzipLevel) : 3,
        brotliQuality: Number.isFinite(options.brotliQuality) ? Number(options.brotliQuality) : 4,
    };

    if (!settings.enabled) {
        return function noopCompressionMiddleware(request, response, next) {
            // Even with compression disabled, expose a no-op `res.flush` so any
            // caller that flushes a streaming response does not throw.
            if (typeof response.flush !== 'function') {
                response.flush = function flush() {};
            }
            next();
        };
    }

    return function compression(request, response, next) {
        let stream = null;
        let ended = false;
        let endLength = 0;
        let emptyEnd = false;
        let selectedEncoding = null;

        const originalWrite = response.write;
        const originalEnd = response.end;
        const originalOn = response.on;

        // Always expose `res.flush` so callers can safely flush streaming
        // responses even when the body is not compressed (no-op in that case).
        response.flush = function flush() {
            if (!stream || ended || stream.destroyed) {
                return;
            }

            try {
                if (selectedEncoding === 'zstd') {
                    stream.flush(ZSTD_FLUSH_KIND);
                } else if (selectedEncoding === 'br') {
                    // Brotli flushes with no arguments.
                    stream.flush();
                } else {
                    stream.flush(zlib.constants.Z_SYNC_FLUSH);
                }
            } catch (error) {
                console.error('[compression] Failed to flush compression stream:', error);
            }
        };

        onHeaders(response, function onResponseHeaders() {
            if (stream || ended) {
                return;
            }

            if (request.method === 'HEAD') {
                return;
            }

            // Partial content must keep its byte ranges, and bodiless responses
            // must not advertise an encoding.
            if (response.statusCode === 206 || response.statusCode === 204 || response.statusCode === 304) {
                return;
            }

            if (response.getHeader('Content-Range')) {
                return;
            }

            // Another middleware or the endpoint already chose an encoding.
            const existingEncoding = response.getHeader('Content-Encoding');
            if (existingEncoding && String(existingEncoding) !== 'identity') {
                return;
            }

            const contentType = response.getHeader('Content-Type');
            if (contentType === undefined || !compressible(String(contentType))) {
                return;
            }

            // This response is a candidate for compression, so any shared cache
            // must key on Accept-Encoding even if this particular response ends
            // up being served uncompressed (below threshold, no match, etc.).
            vary(response, 'Accept-Encoding');

            if (String(contentType).toLowerCase().startsWith('text/event-stream')) {
                return;
            }

            if (!shouldTransform(response)) {
                return;
            }

            const contentLengthHeader = response.getHeader('Content-Length');
            const hasContentLength = contentLengthHeader !== undefined && contentLengthHeader !== null;
            const contentLength = Number(contentLengthHeader);
            const payloadLength = hasContentLength && Number.isFinite(contentLength) ? contentLength : endLength;

            // Never spend CPU wrapping a body smaller than the threshold. A known
            // `Content-Length: 0` (or an `end()` without a body) is also skipped,
            // while chunked responses of unknown size are still compressed.
            if (hasContentLength && payloadLength < settings.threshold) {
                return;
            }
            if (!hasContentLength && emptyEnd) {
                return;
            }

            const encoding = negotiateEncoding(request);
            if (!encoding) {
                return;
            }

            try {
                stream = createCompressionStream(encoding, settings);
            } catch (error) {
                console.error('[compression] Failed to create compression stream:', error);
                stream = null;
                return;
            }

            selectedEncoding = encoding;
            response.setHeader('Content-Encoding', encoding);
            response.removeHeader('Content-Length');

            stream.on('data', function onStreamData(chunk) {
                if (stream.destroyed) {
                    return;
                }
                if (originalWrite.call(response, chunk) === false) {
                    stream.pause();
                }
            });

            stream.on('end', function onStreamEnd() {
                if (!response.writableEnded) {
                    originalEnd.call(response);
                }
            });

            stream.on('error', function onStreamError(error) {
                console.error('[compression] Compression stream error:', error);
                if (!response.writableEnded) {
                    originalEnd.call(response);
                }
            });

            originalOn.call(response, 'drain', function onResponseDrain() {
                if (stream && !stream.destroyed) {
                    stream.resume();
                }
            });

            originalOn.call(response, 'close', function onResponseClose() {
                if (stream && !stream.destroyed) {
                    stream.destroy();
                }
            });
        });

        response.write = function write(chunk, encoding) {
            if (ended) {
                return false;
            }

            if (!response.headersSent) {
                response.writeHead(response.statusCode);
            }

            if (!stream) {
                return originalWrite.call(this, chunk, encoding);
            }

            if (!chunk) {
                return true;
            }

            // The client may have disconnected, destroying the compression
            // stream; never write to a destroyed stream.
            if (stream.destroyed) {
                return false;
            }

            stream.write(toBuffer(chunk, encoding));

            // Backpressure is handled by pausing the compression stream when the
            // socket is full (see the `data` handler), not by reporting the
            // compressor's internal buffer state to the caller. Returning false
            // here would pause the source and wait for a `drain` event that may
            // never fire, deadlocking large file transfers.
            return true;
        };

        response.end = function end(chunk, encoding, callback) {
            if (typeof chunk === 'function') {
                callback = chunk;
                chunk = undefined;
                encoding = undefined;
            }

            if (ended) {
                return response;
            }

            if (!response.headersSent) {
                endLength = chunkLength(chunk, encoding);
                emptyEnd = !chunk && response.getHeader('Content-Length') === undefined;
                response.writeHead(response.statusCode);
            }

            if (!stream) {
                return originalEnd.call(this, chunk, encoding, callback);
            }

            ended = true;

            if (typeof callback === 'function') {
                // Fire only once the response has actually finished flushing the
                // final compressed chunk to the client, not merely when the
                // readable side of the compressor ends.
                response.once('finish', callback);
            }

            if (stream.destroyed) {
                return response;
            }

            if (chunk) {
                stream.write(toBuffer(chunk, encoding));
            }
            stream.end();
            return response;
        };

        next();
    };
}
