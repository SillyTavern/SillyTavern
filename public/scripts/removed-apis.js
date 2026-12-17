/**
 * Upgrades saved settings that refer to APIs OniTavern no longer supports:
 * AI Horde, NovelAI, KoboldAI Classic and the SillyTavern Extras API. Also gives the
 * captioning and vector storage extensions their own local server URLs, which they used
 * to read from the Text Completion settings.
 *
 * This module has no imports, so it can run before any other module reads the settings
 * and can be tested on its own.
 */

/**
 * Tokenizer IDs that belonged to removed APIs: NerdStash (4), NerdStash v2 (5) and KoboldAI Classic (10).
 * The other IDs stay as they are, so saved settings keep working.
 */
const REMOVED_TOKENIZER_IDS = [4, 5, 10];

/** ID of the "Best match" tokenizer. */
const BEST_MATCH_TOKENIZER_ID = 99;

/**
 * Keys of `extension_settings` that only the SillyTavern Extras API used: its URL, its API key
 * (saved in plain text, so it must not linger), the auto-connect flag, and the settings of the
 * Extras-only RVC and ChromaDB extensions.
 */
const REMOVED_EXTENSION_SETTINGS_KEYS = ['apiUrl', 'apiKey', 'autoConnect', 'rvc', 'chromadb'];

/** Captioning APIs that run on a local server. */
const LOCAL_CAPTION_APIS = ['ollama', 'llamacpp', 'ooba', 'koboldcpp', 'vllm'];

/** Vector Storage sources that run on a local server. */
const LOCAL_VECTOR_SOURCES = ['ollama', 'llamacpp', 'vllm', 'koboldcpp'];

/**
 * Gives an extension that used a Text Completion server URL its own copy of it.
 * Captioning and Vector Storage used the URL saved in the Text Completion settings unless their
 * "secondary URL" checkbox was on. Now they always use their own URL.
 * @param {object} target Extension settings with `alt_endpoint_url`. Changed in place.
 * @param {string} enabledKey Key of the old checkbox, which is deleted.
 * @param {string|undefined} serverUrl Text Completion server URL for the extension's API, if any.
 * @returns {boolean} Whether anything changed.
 */
function migrateLocalServerUrl(target, enabledKey, serverUrl) {
    const hadCheckbox = Object.hasOwn(target, enabledKey);
    const usedOwnUrl = target[enabledKey] === true;
    delete target[enabledKey];

    // Without the checkbox key, only fill an empty URL, so that the copy happens once.
    if (usedOwnUrl || typeof serverUrl !== 'string' || !serverUrl || (!hadCheckbox && target.alt_endpoint_url)) {
        return hadCheckbox;
    }

    target.alt_endpoint_url = serverUrl;
    return true;
}

/** Chat Completion source used in place of a removed API. */
export const FALLBACK_CHAT_COMPLETION_SOURCE = 'openrouter';

/**
 * Changes saved settings that use a removed API to a supported one.
 * @param {object} settings Settings as parsed from settings.json. Changed in place.
 * @returns {{ changed: boolean, notices: string[] }} Whether anything changed, and one message per API switch to show the user.
 */
export function migrateRemovedApis(settings) {
    /** @type {string[]} */
    const notices = [];
    let changed = false;

    const mainApi = settings.main_api;

    if (mainApi === undefined || mainApi === 'koboldhorde' || mainApi === 'novel') {
        settings.main_api = 'openai';
        // Old settings files keep the Chat Completion settings at the top level.
        const chatCompletionSettings = settings.oai_settings ?? settings;
        chatCompletionSettings.chat_completion_source = FALLBACK_CHAT_COMPLETION_SOURCE;
        changed = true;

        if (mainApi === 'koboldhorde') {
            notices.push('AI Horde is no longer supported. Switched to Chat Completion with OpenRouter. Add an OpenRouter API key, or pick another source, in the API Connections panel.');
        }

        if (mainApi === 'novel') {
            notices.push('NovelAI is no longer supported. Switched to Chat Completion with OpenRouter. Add an OpenRouter API key, or pick another source, in the API Connections panel.');
        }
    }

    if (mainApi === 'kobold') {
        settings.main_api = 'textgenerationwebui';
        settings.textgenerationwebui_settings ??= {};
        const textgenSettings = settings.textgenerationwebui_settings;
        textgenSettings.type = 'koboldcpp';
        textgenSettings.server_urls ??= {};

        if (!textgenSettings.server_urls.koboldcpp) {
            const koboldUrl = settings.kai_settings?.api_server ?? settings.api_server;
            if (typeof koboldUrl === 'string' && koboldUrl.trim()) {
                // KoboldAI Classic URLs end in /api; Text Completion adds the path itself.
                textgenSettings.server_urls.koboldcpp = koboldUrl.trim().replace(/\/+$/, '').replace(/\/api$/i, '');
            }
        }

        changed = true;
        notices.push('KoboldAI Classic is no longer supported. Switched to Text Completion with KoboldCpp, which serves the same models. Check the server URL in the API Connections panel.');
    }

    if (settings.power_user && REMOVED_TOKENIZER_IDS.includes(settings.power_user.tokenizer)) {
        settings.power_user.tokenizer = BEST_MATCH_TOKENIZER_ID;
        changed = true;
    }

    const extensionSettings = settings.extension_settings;
    if (extensionSettings && typeof extensionSettings === 'object') {
        for (const key of REMOVED_EXTENSION_SETTINGS_KEYS) {
            if (Object.hasOwn(extensionSettings, key)) {
                delete extensionSettings[key];
                changed = true;
            }
        }

        const textgenSettings = settings.textgenerationwebui_settings;
        const serverUrls = textgenSettings?.server_urls ?? {};

        const caption = extensionSettings.caption;
        if (caption && typeof caption === 'object') {
            const api = LOCAL_CAPTION_APIS.includes(caption.multimodal_api) ? caption.multimodal_api : null;
            changed = migrateLocalServerUrl(caption, 'alt_endpoint_enabled', api ? serverUrls[api] : undefined) || changed;

            // "Currently selected" used the model chosen in the Text Completion settings.
            if (caption.multimodal_model === 'ollama_current') {
                caption.multimodal_model = 'ollama_custom';
                caption.ollama_custom_model = textgenSettings?.ollama_model || caption.ollama_custom_model || '';
                changed = true;
            }

            if (caption.multimodal_model === 'vllm_current') {
                caption.multimodal_model = 'vllm_custom';
                caption.vllm_model = textgenSettings?.vllm_model || caption.vllm_model || '';
                changed = true;
            }
        }

        const vectors = extensionSettings.vectors;
        if (vectors && typeof vectors === 'object') {
            const source = LOCAL_VECTOR_SOURCES.includes(vectors.source) ? vectors.source : null;
            changed = migrateLocalServerUrl(vectors, 'use_alt_endpoint', source ? serverUrls[source] : undefined) || changed;
        }
    }

    return { changed, notices };
}
