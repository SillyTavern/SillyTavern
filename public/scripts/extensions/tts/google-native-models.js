const DEFAULT_GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const LEGACY_TTS_MODEL = 'gemini-3.1-flash-tts-preview';

// These preview IDs retire on December 18, 2026 on the Gemini Developer API.
const GEMINI_TTS_REPLACEMENTS = new Map([
    ['gemini-2.5-flash-preview-tts', DEFAULT_GEMINI_TTS_MODEL],
    ['gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts'],
    [LEGACY_TTS_MODEL, DEFAULT_GEMINI_TTS_MODEL],
]);

/**
 * @param {string | undefined} api The configured Google API type.
 * @param {string | undefined} reverseProxy The configured reverse proxy, if used.
 * @returns {boolean} Whether the request goes directly to the Gemini Developer API.
 */
export function isGeminiDeveloperTts(api, reverseProxy) {
    return api !== 'vertexai' && !reverseProxy;
}

/**
 * Selects a Google TTS model without rewriting a custom endpoint's model IDs.
 * @param {string | null | undefined} model The configured model, if set.
 * @param {string | undefined} api The configured Google API type.
 * @param {string | undefined} reverseProxy The configured reverse proxy, if used.
 * @returns {string} The model to send to the speech API.
 */
export function resolveGoogleTtsModel(model, api, reverseProxy) {
    if (!isGeminiDeveloperTts(api, reverseProxy)) {
        return model || LEGACY_TTS_MODEL;
    }

    return model ? GEMINI_TTS_REPLACEMENTS.get(model) ?? model : DEFAULT_GEMINI_TTS_MODEL;
}
