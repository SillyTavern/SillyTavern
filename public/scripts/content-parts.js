// Canonical isomorphic multipart ContentPart model shared across SillyTavern
// browser UI, server prompt converters, and `src/kernel/`.
//
// Zero DOM / zero Node-only imports: runs identically in browser ESM and Node ESM.
//
// Design invariants:
//   1. Ordered `ContentPart[]` is the canonical representation for BOTH chat
//      messages (`msg.extra.content_parts`) AND tool results
//      (`invocation.result_parts`), eliminating string-only tool coercion and
//      backward-in-time `[[image:UUID]]` assistant-message splicing.
//   2. 100% lossless backwards compatibility with upstream ST `.jsonl` chats,
//      `swipes[]`, `swipe_info[]`, and replay:
//        - Legacy messages without `extra.content_parts` lazily project from
//          `msg.mes` + `msg.extra.media[]` (honoring legacy `[[image:UUID]]`
//          markers if present).
//        - Storing canonical `content_parts` inside `msg.extra` means
//          `syncMesToSwipe` / `syncSwipeToMes` snapshot and restore multipart
//          turns automatically across swipes without changing `.jsonl` schema.
//   3. Display mode (`extra.media_display === 'gallery'`) NEVER truncates what
//      the model perceives; per-part `sendToModel === false` is the explicit opt-out.

export const CONTENT_PART_TYPES = Object.freeze({
    TEXT: 'text',
    IMAGE: 'image',
    AUDIO: 'audio',
    VIDEO: 'video',
    DOCUMENT: 'document',
    JSON: 'json',
});

export const INLINE_IMAGE_MARKER_RE = /\[\[image:[\w-]+\]\]/g;

const AUDIO_MIME_TO_FORMAT = Object.freeze({
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/ogg': 'ogg',
    'audio/flac': 'flac',
    'audio/webm': 'webm',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/aac': 'aac',
});

const AUDIO_FORMAT_TO_MIME = Object.freeze({
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    webm: 'audio/webm',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
});

/**
 * Parse a `data:<mime>[;base64],<payload>` URI without touching Node Buffer.
 * @param {string} str
 * @returns {{ mimeType: string, isBase64: boolean, payload: string } | null}
 */
export function parseDataUri(str) {
    if (typeof str !== 'string') return null;
    const match = str.match(/^data:([^;,]+)?(?:;(base64))?,(.*)$/s);
    if (!match) return null;
    return {
        mimeType: (match[1] || 'application/octet-stream').trim().toLowerCase(),
        isBase64: match[2] === 'base64',
        payload: match[3] || '',
    };
}

/**
 * Infer a canonical `data:<mime>;base64,<data>` URL from a canonical media part
 * if it carries inline `data` instead of `url`.
 * @param {object} part
 * @returns {string}
 */
export function getMediaPartUrl(part) {
    if (!part || typeof part !== 'object') return '';
    if (typeof part.url === 'string' && part.url.length > 0) return part.url;
    if (part.type === 'image_url' && typeof part.image_url?.url === 'string') return part.image_url.url;
    if (part.type === 'video_url' && typeof part.video_url?.url === 'string') return part.video_url.url;
    if (part.type === 'audio_url' && typeof part.audio_url?.url === 'string') return part.audio_url.url;
    if (part.type === 'input_audio' && typeof part.input_audio?.data === 'string') {
        const fmt = String(part.input_audio.format || 'mp3').toLowerCase();
        const mime = AUDIO_FORMAT_TO_MIME[fmt] || `audio/${fmt}`;
        return `data:${mime};base64,${part.input_audio.data}`;
    }
    if (typeof part.data === 'string' && part.data.length > 0) {
        if (part.data.startsWith('data:')) return part.data;
        const fallbackMime = part.type === 'audio'
            ? 'audio/mpeg'
            : part.type === 'video'
                ? 'video/mp4'
                : part.type === 'document'
                    ? 'application/pdf'
                    : 'image/png';
        const mime = part.mimeType || part.mime_type || fallbackMime;
        return `data:${mime};base64,${part.data}`;
    }
    return '';
}

function normalizeSendToModel(raw) {
    if (raw === false) return false;
    return true;
}

function buildCanonicalMediaPart(type, fields = {}) {
    const out = { type };
    if (typeof fields.url === 'string' && fields.url.length > 0) out.url = fields.url;
    if (typeof fields.data === 'string' && fields.data.length > 0) out.data = fields.data;
    if (typeof fields.mimeType === 'string' && fields.mimeType.length > 0) out.mimeType = fields.mimeType;
    if (typeof fields.detail === 'string' && fields.detail.length > 0) out.detail = fields.detail;
    if (typeof fields.alt === 'string' && fields.alt.length > 0) out.alt = fields.alt;
    if (typeof fields.title === 'string' && fields.title.length > 0) out.title = fields.title;
    if (typeof fields.mediaId === 'string' && fields.mediaId.length > 0) out.mediaId = fields.mediaId;
    if (typeof fields.source === 'string' && fields.source.length > 0) out.source = fields.source;
    if (typeof fields.marker === 'string' && fields.marker.length > 0) out.marker = fields.marker;
    if (fields.sendToModel === false) out.sendToModel = false;
    return out;
}

/**
 * Normalize a single wire or canonical part into the unified `ContentPart` union:
 *   `text | image | audio | video | document | json`.
 *
 * Accepts canonical parts AND OpenAI/Anthropic/Gemini/ST sidecar shapes:
 *   - `{ type: 'image_url', image_url: { url, detail?, label? } }` -> `{ type: 'image', ... }`
 *   - `{ type: 'video_url', video_url: { url, detail? } }`         -> `{ type: 'video', ... }`
 *   - `{ type: 'audio_url', audio_url: { url } }`                  -> `{ type: 'audio', ... }`
 *   - `{ type: 'input_audio', input_audio: { data, format } }`     -> `{ type: 'audio', ... }`
 *   - `{ type: 'image', mimeType, data, url, alt, ... }`           -> `{ type: 'image', ... }`
 *   - `{ type: 'file' | 'document', ... }`                         -> `{ type: 'document', ... }`
 *
 * @param {unknown} part
 * @returns {object | null}
 */
export function normalizeContentPart(part) {
    if (part == null) return null;
    if (typeof part === 'string') {
        return part.length > 0 ? { type: CONTENT_PART_TYPES.TEXT, text: part } : null;
    }
    if (typeof part !== 'object') {
        return { type: CONTENT_PART_TYPES.JSON, data: part };
    }

    const type = typeof part.type === 'string' ? part.type.toLowerCase() : '';
    const sendToModel = normalizeSendToModel(part.sendToModel ?? part.send_to_model);

    if (type === 'text') {
        const text = String(part.text ?? '');
        return { type: CONTENT_PART_TYPES.TEXT, text };
    }

    if (type === 'image' || type === 'image_url') {
        const url = typeof part.url === 'string'
            ? part.url
            : (typeof part.image_url?.url === 'string' ? part.image_url.url : undefined);
        const parsed = url ? parseDataUri(url) : null;
        const data = typeof part.data === 'string'
            ? part.data
            : (part.source?.type === 'base64' && typeof part.source?.data === 'string' ? part.source.data : undefined);
        const mimeType = part.mimeType
            || part.mime_type
            || part.source?.media_type
            || parsed?.mimeType
            || undefined;
        return buildCanonicalMediaPart(CONTENT_PART_TYPES.IMAGE, {
            url,
            data,
            mimeType,
            detail: part.detail || part.image_url?.detail,
            alt: part.alt || part.image_url?.label,
            title: part.title || part.image_url?.label || part.alt,
            mediaId: part.mediaId || part.media_id,
            source: typeof part.source === 'string' ? part.source : undefined,
            marker: part.marker,
            sendToModel,
        });
    }

    if (type === 'video' || type === 'video_url') {
        const url = typeof part.url === 'string'
            ? part.url
            : (typeof part.video_url?.url === 'string' ? part.video_url.url : undefined);
        const parsed = url ? parseDataUri(url) : null;
        return buildCanonicalMediaPart(CONTENT_PART_TYPES.VIDEO, {
            url,
            data: typeof part.data === 'string' ? part.data : undefined,
            mimeType: part.mimeType || part.mime_type || parsed?.mimeType,
            detail: part.detail || part.video_url?.detail,
            title: part.title,
            mediaId: part.mediaId || part.media_id,
            source: typeof part.source === 'string' ? part.source : undefined,
            marker: part.marker,
            sendToModel,
        });
    }

    if (type === 'audio' || type === 'audio_url' || type === 'input_audio') {
        const url = typeof part.url === 'string'
            ? part.url
            : (typeof part.audio_url?.url === 'string' ? part.audio_url.url : undefined);
        const parsed = url ? parseDataUri(url) : null;
        const inputAudioData = part.input_audio?.data;
        const inputAudioFmt = part.input_audio?.format ? String(part.input_audio.format).toLowerCase() : null;
        const mimeType = part.mimeType
            || part.mime_type
            || parsed?.mimeType
            || (inputAudioFmt ? (AUDIO_FORMAT_TO_MIME[inputAudioFmt] || `audio/${inputAudioFmt}`) : undefined);
        return buildCanonicalMediaPart(CONTENT_PART_TYPES.AUDIO, {
            url,
            data: typeof part.data === 'string'
                ? part.data
                : (typeof inputAudioData === 'string' ? inputAudioData : undefined),
            mimeType,
            title: part.title,
            mediaId: part.mediaId || part.media_id,
            source: typeof part.source === 'string' ? part.source : undefined,
            marker: part.marker,
            sendToModel,
        });
    }

    if (type === 'document' || type === 'file') {
        const url = typeof part.url === 'string'
            ? part.url
            : (typeof part.file_url === 'string' ? part.file_url : undefined);
        const parsed = url ? parseDataUri(url) : null;
        return buildCanonicalMediaPart(CONTENT_PART_TYPES.DOCUMENT, {
            url,
            data: typeof part.data === 'string'
                ? part.data
                : (part.source?.type === 'base64' && typeof part.source?.data === 'string' ? part.source.data : undefined),
            mimeType: part.mimeType || part.mime_type || part.source?.media_type || parsed?.mimeType,
            title: part.title || part.name || part.filename,
            mediaId: part.mediaId || part.media_id,
            source: typeof part.source === 'string' ? part.source : undefined,
            sendToModel,
        });
    }

    if (type === 'json') {
        return { type: CONTENT_PART_TYPES.JSON, data: part.data };
    }

    // Unknown object with a `type` field — preserve defensively rather than dropping.
    if (type) {
        return { ...part };
    }

    return { type: CONTENT_PART_TYPES.JSON, data: part };
}

/**
 * Normalize string, single part, or array into canonical `ContentPart[]`.
 * @param {unknown} input
 * @returns {Array<object>}
 */
export function normalizeContentParts(input) {
    if (input == null) return [];
    if (typeof input === 'string') {
        return input.length > 0 ? [{ type: CONTENT_PART_TYPES.TEXT, text: input }] : [];
    }
    if (Array.isArray(input)) {
        const out = [];
        for (const item of input) {
            const norm = normalizeContentPart(item);
            if (norm) out.push(norm);
        }
        return out;
    }
    const single = normalizeContentPart(input);
    return single ? [single] : [];
}

/**
 * True if the parts list contains at least one media/non-text part.
 * @param {Array<object>} parts
 * @returns {boolean}
 */
export function hasMediaParts(parts) {
    if (!Array.isArray(parts)) return false;
    return parts.some((p) => p && (
        p.type === CONTENT_PART_TYPES.IMAGE
        || p.type === CONTENT_PART_TYPES.AUDIO
        || p.type === CONTENT_PART_TYPES.VIDEO
        || p.type === CONTENT_PART_TYPES.DOCUMENT
        || p.type === 'image_url'
        || p.type === 'audio_url'
        || p.type === 'video_url'
        || p.type === 'input_audio'
    ));
}

/**
 * Convert canonical `ContentPart[]` to plain text (for regex/World Info/display/logs).
 * @param {unknown} parts
 * @param {{ includeMediaPlaceholders?: boolean }} [opts]
 * @returns {string}
 */
export function contentPartsToText(parts, opts = {}) {
    if (typeof parts === 'string') return parts;
    if (!Array.isArray(parts)) return '';
    const includeMedia = opts.includeMediaPlaceholders !== false;
    return parts
        .map((raw) => {
            if (typeof raw === 'string') return raw;
            if (!raw || typeof raw !== 'object') return '';
            const p = normalizeContentPart(raw);
            if (!p) return '';
            if (p.type === CONTENT_PART_TYPES.TEXT) return String(p.text ?? '');
            if (p.type === CONTENT_PART_TYPES.IMAGE) {
                return includeMedia ? `[image:${p.title || p.alt || p.mediaId || 'media'}]` : '';
            }
            if (p.type === CONTENT_PART_TYPES.AUDIO) {
                return includeMedia ? `[audio:${p.title || p.mediaId || 'media'}]` : '';
            }
            if (p.type === CONTENT_PART_TYPES.VIDEO) {
                return includeMedia ? `[video:${p.title || p.mediaId || 'media'}]` : '';
            }
            if (p.type === CONTENT_PART_TYPES.DOCUMENT) {
                return includeMedia ? `[document:${p.title || p.mediaId || 'file'}]` : '';
            }
            if (p.type === CONTENT_PART_TYPES.JSON) return JSON.stringify(p.data);
            return '';
        })
        .filter(Boolean)
        .join('\n');
}

/**
 * Extract ONLY the prose text segments of a `ContentPart[]` (no `[image:...]` tags).
 * Used for projecting `msg.mes` cleanly from `msg.extra.content_parts`.
 * @param {Array<object>} parts
 * @returns {string}
 */
export function contentPartsToPlainProse(parts) {
    return contentPartsToText(parts, { includeMediaPlaceholders: false });
}

function mediaAttachmentToPart(media) {
    if (!media || typeof media !== 'object' || !media.url) return null;
    const rawType = String(media.type || 'image').toLowerCase();
    const type = rawType === 'video'
        ? CONTENT_PART_TYPES.VIDEO
        : rawType === 'audio'
            ? CONTENT_PART_TYPES.AUDIO
            : rawType === 'document' || rawType === 'file'
                ? CONTENT_PART_TYPES.DOCUMENT
                : CONTENT_PART_TYPES.IMAGE;
    const parsed = parseDataUri(media.url);
    return buildCanonicalMediaPart(type, {
        url: media.url,
        mimeType: media.mimeType || media.mime_type || parsed?.mimeType,
        detail: media.detail,
        title: media.title,
        alt: media.alt,
        mediaId: media.mediaId || media.media_id,
        source: media.source,
        marker: media.marker,
        sendToModel: normalizeSendToModel(media.sendToModel ?? media.send_to_model),
    });
}

function partToLegacyMediaAttachment(part) {
    if (!part || typeof part !== 'object') return null;
    if (![CONTENT_PART_TYPES.IMAGE, CONTENT_PART_TYPES.AUDIO, CONTENT_PART_TYPES.VIDEO].includes(part.type)) {
        return null;
    }
    const url = getMediaPartUrl(part);
    if (!url) return null;
    const out = {
        url,
        type: part.type,
    };
    if (part.title || part.alt) out.title = part.title || part.alt;
    if (part.source) out.source = part.source;
    if (part.marker) out.marker = part.marker;
    if (part.mediaId) out.mediaId = part.mediaId;
    if (part.sendToModel === false) out.send_to_model = false;
    return out;
}

/**
 * Derive the canonical ordered `ContentPart[]` for a SillyTavern `ChatMessage`.
 *
 * Precedence:
 *   1. If `msg.extra.content_parts` is an array, normalize and return it directly.
 *   2. Otherwise, lazily project from legacy `msg.mes` + `msg.extra.media[]`:
 *      - Any `extra.media[]` entry with a positional `marker` (`[[image:UUID]]`)
 *        present in `msg.mes` is spliced cleanly at that exact text position
 *        (and the marker itself is stripped).
 *      - Remaining `extra.media[]` entries are appended in array order.
 *      - IMPORTANT: `extra.media_display === 'gallery'` is strictly a UI layout
 *        preference and NEVER drops media attachments from the returned parts.
 *
 * @param {object} msg SillyTavern `ChatMessage`
 * @param {{ forModel?: boolean }} [opts]
 * @returns {Array<object>}
 */
export function messageToContentParts(msg, opts = {}) {
    if (!msg || typeof msg !== 'object') return [];
    const forModel = opts.forModel === true;

    let parts;
    if (Array.isArray(msg.extra?.content_parts) && msg.extra.content_parts.length > 0) {
        parts = normalizeContentParts(msg.extra.content_parts);
    } else {
        const rawText = typeof msg.mes === 'string' ? msg.mes : '';
        const mediaList = Array.isArray(msg.extra?.media) ? msg.extra.media : [];
        parts = [];
        if (rawText.length > 0) {
            parts.push({ type: CONTENT_PART_TYPES.TEXT, text: rawText });
        }

        for (const media of mediaList) {
            const mediaPart = mediaAttachmentToPart(media);
            if (!mediaPart) continue;

            let spliced = false;
            if (typeof media.marker === 'string' && media.marker.length > 0) {
                for (let i = 0; i < parts.length; i++) {
                    const p = parts[i];
                    if (p.type !== CONTENT_PART_TYPES.TEXT) continue;
                    const idx = p.text.indexOf(media.marker);
                    if (idx < 0) continue;
                    const before = p.text.slice(0, idx);
                    const after = p.text.slice(idx + media.marker.length);
                    const replacement = [];
                    if (before.length > 0) replacement.push({ type: CONTENT_PART_TYPES.TEXT, text: before });
                    replacement.push(mediaPart);
                    if (after.length > 0) replacement.push({ type: CONTENT_PART_TYPES.TEXT, text: after });
                    parts.splice(i, 1, ...replacement);
                    spliced = true;
                    break;
                }
            }
            if (!spliced) {
                parts.push(mediaPart);
            }
        }
    }

    if (forModel) {
        return parts.filter((p) => p && p.sendToModel !== false);
    }
    return parts;
}

/**
 * Write canonical `ContentPart[]` onto a SillyTavern `ChatMessage`, keeping
 * `msg.extra.content_parts` as source of truth while synchronizing legacy
 * `msg.mes` (clean prose) and `msg.extra.media[]` for full backwards
 * compatibility with existing UI renderers, extensions, swipes, and replays.
 *
 * @param {object} msg
 * @param {Array<object>|string} inputParts
 * @param {{ syncLegacyMedia?: boolean, syncLegacyMes?: boolean }} [opts]
 * @returns {Array<object>}
 */
export function setMessageContentParts(msg, inputParts, opts = {}) {
    if (!msg || typeof msg !== 'object') return [];
    const parts = normalizeContentParts(inputParts);
    if (!msg.extra || typeof msg.extra !== 'object') msg.extra = {};
    msg.extra.content_parts = parts;

    if (opts.syncLegacyMes !== false) {
        msg.mes = contentPartsToPlainProse(parts);
    }
    if (opts.syncLegacyMedia !== false) {
        const legacyMedia = parts
            .map(partToLegacyMediaAttachment)
            .filter(Boolean);
        if (legacyMedia.length > 0) {
            msg.extra.media = legacyMedia;
            if (typeof msg.extra.media_index !== 'number' || msg.extra.media_index >= legacyMedia.length) {
                msg.extra.media_index = legacyMedia.length - 1;
            }
            if (msg.extra.inline_image === undefined) {
                msg.extra.inline_image = true;
            }
        } else if (Array.isArray(msg.extra.media)) {
            delete msg.extra.media;
        }
    }
    return parts;
}

/**
 * Normalize a tool action's return value into `{ text, parts, hasMedia }`.
 *
 * Supports:
 *   - Plain string
 *   - `ContentPart[]` array (canonical or OpenAI wire shapes)
 *   - Structured tool result `{ summary?, text?, parts?, embed?, ...rest }`
 *   - Arbitrary JSON object (stringified cleanly for legacy `result` field)
 *
 * Never drops media parts, and never dumps megabyte base64 `embed` payloads
 * into the legacy string `text` summary.
 *
 * @param {unknown} raw
 * @returns {{ text: string, parts: Array<object>, hasMedia: boolean }}
 */
export function normalizeToolResult(raw) {
    if (raw == null) {
        return { text: '', parts: [], hasMedia: false };
    }
    if (typeof raw === 'string') {
        const parts = raw.length > 0 ? [{ type: CONTENT_PART_TYPES.TEXT, text: raw }] : [];
        return { text: raw, parts, hasMedia: false };
    }
    if (Array.isArray(raw)) {
        const looksLikeParts = raw.length > 0 && raw.every(
            (item) => typeof item === 'string' || (item && typeof item === 'object' && typeof item.type === 'string'),
        );
        if (looksLikeParts) {
            const parts = normalizeContentParts(raw);
            return {
                text: contentPartsToText(parts),
                parts,
                hasMedia: hasMediaParts(parts),
            };
        }
        const json = JSON.stringify(raw);
        return { text: json, parts: [{ type: CONTENT_PART_TYPES.TEXT, text: json }], hasMedia: false };
    }
    if (typeof raw === 'object') {
        const explicitParts = Array.isArray(raw.parts)
            ? raw.parts
            : (Array.isArray(raw.content_parts)
                ? raw.content_parts
                : (Array.isArray(raw.embed) ? raw.embed : null));

        if (explicitParts) {
            const normalizedMediaAndText = normalizeContentParts(explicitParts);
            let summaryText = '';
            if (typeof raw.summary === 'string' && raw.summary.trim().length > 0) {
                summaryText = raw.summary.trim();
            } else if (typeof raw.text === 'string' && raw.text.trim().length > 0) {
                summaryText = raw.text.trim();
            } else {
                const { embed: _e, parts: _p, content_parts: _cp, ...lean } = raw;
                const keys = Object.keys(lean);
                summaryText = keys.length > 0 ? JSON.stringify(lean) : contentPartsToPlainProse(normalizedMediaAndText);
            }

            const parts = [];
            if (summaryText) {
                parts.push({ type: CONTENT_PART_TYPES.TEXT, text: summaryText });
            }
            for (const p of normalizedMediaAndText) {
                // Avoid duplicating identical summary text if it was also in embed/parts.
                if (p.type === CONTENT_PART_TYPES.TEXT && p.text.trim() === summaryText) continue;
                parts.push(p);
            }
            return {
                text: summaryText || contentPartsToText(parts),
                parts,
                hasMedia: hasMediaParts(parts),
            };
        }

        if (typeof raw.type === 'string' && (
            raw.type === 'image' || raw.type === 'image_url'
            || raw.type === 'audio' || raw.type === 'audio_url' || raw.type === 'input_audio'
            || raw.type === 'video' || raw.type === 'video_url'
            || raw.type === 'document' || raw.type === 'text'
        )) {
            const p = normalizeContentPart(raw);
            const parts = p ? [p] : [];
            return { text: contentPartsToText(parts), parts, hasMedia: hasMediaParts(parts) };
        }

        const json = JSON.stringify(raw);
        return { text: json, parts: [{ type: CONTENT_PART_TYPES.TEXT, text: json }], hasMedia: false };
    }

    const str = String(raw);
    return { text: str, parts: [{ type: CONTENT_PART_TYPES.TEXT, text: str }], hasMedia: false };
}

/**
 * Convert canonical `ContentPart[]` into standard OpenAI chat-completions wire
 * content (plain string when text-only, or OpenAI multipart array when media
 * parts are present).
 *
 * Uses standard `input_audio` for audio when inline base64 is available (falling
 * back to `audio_url` for remote URLs), `image_url` for images, and `video_url`
 * for videos.
 *
 * @param {Array<object>|string} input
 * @param {{ defaultImageDetail?: string, audioWireMode?: 'input_audio'|'audio_url' }} [opts]
 * @returns {string | Array<object>}
 */
export function contentPartsToOpenAiWire(input, opts = {}) {
    if (typeof input === 'string') return input;
    const parts = normalizeContentParts(input).filter((p) => p.sendToModel !== false);
    if (parts.length === 0) return '';
    if (!hasMediaParts(parts)) {
        return parts
            .map((p) => (p.type === CONTENT_PART_TYPES.TEXT ? p.text : JSON.stringify(p.data)))
            .join('\n');
    }

    const defaultDetail = opts.defaultImageDetail || undefined;
    const audioWireMode = opts.audioWireMode || 'input_audio';
    const wire = [];

    for (const p of parts) {
        if (p.type === CONTENT_PART_TYPES.TEXT) {
            if (p.text !== '') wire.push({ type: 'text', text: p.text });
        } else if (p.type === CONTENT_PART_TYPES.IMAGE) {
            const url = getMediaPartUrl(p);
            if (!url) continue;
            const detail = p.detail || defaultDetail;
            wire.push({
                type: 'image_url',
                image_url: detail ? { url, detail } : { url },
            });
        } else if (p.type === CONTENT_PART_TYPES.VIDEO) {
            const url = getMediaPartUrl(p);
            if (!url) continue;
            const detail = p.detail || defaultDetail;
            wire.push({
                type: 'video_url',
                video_url: detail ? { url, detail } : { url },
            });
        } else if (p.type === CONTENT_PART_TYPES.AUDIO) {
            const url = getMediaPartUrl(p);
            const parsed = url ? parseDataUri(url) : null;
            if (audioWireMode === 'input_audio' && (p.data || (parsed && parsed.isBase64))) {
                const mime = (p.mimeType || parsed?.mimeType || 'audio/mpeg').toLowerCase();
                const format = AUDIO_MIME_TO_FORMAT[mime] || 'mp3';
                const data = p.data || parsed.payload;
                wire.push({
                    type: 'input_audio',
                    input_audio: { data, format },
                });
            } else if (url) {
                wire.push({
                    type: 'audio_url',
                    audio_url: { url },
                });
            }
        } else if (p.type === CONTENT_PART_TYPES.DOCUMENT) {
            const url = getMediaPartUrl(p);
            if (url) {
                wire.push({
                    type: 'file',
                    file: {
                        ...(p.title ? { filename: p.title } : {}),
                        file_data: url,
                    },
                });
            }
        } else if (p.type === CONTENT_PART_TYPES.JSON) {
            wire.push({ type: 'text', text: JSON.stringify(p.data) });
        }
    }

    return wire.length > 0 ? wire : '';
}
