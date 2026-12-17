/**
 * Upgrades saved settings that refer to APIs OniTavern no longer supports:
 * AI Horde, NovelAI, KoboldAI Classic, Text Completion and the SillyTavern Extras API.
 * Also gives the captioning and vector storage extensions their own local server URLs,
 * which they used to read from the Text Completion settings.
 *
 * This module has no imports, so it can run before any other module reads the settings
 * and can be tested on its own.
 */

/**
 * Tokenizer IDs that belonged to removed APIs: NerdStash (4), NerdStash v2 (5), the Text Completion
 * server's tokenizer (6 and 9) and KoboldAI Classic (10).
 * The other IDs stay as they are, so saved settings keep working.
 */
const REMOVED_TOKENIZER_IDS = [4, 5, 6, 9, 10];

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
 * Gives an extension that used a Text Completion server URL its own `server_url`.
 * Captioning and Vector Storage used the URL saved in the Text Completion settings, or their
 * `alt_endpoint_url` when their "secondary URL" checkbox was on. Runs once: `server_url` marks it done.
 * @param {object} target Extension settings. Changed in place.
 * @param {string} enabledKey Key of the old checkbox.
 * @param {string|undefined} textCompletionUrl Text Completion server URL for the extension's API, if any.
 * @returns {boolean} Whether anything changed.
 */
function migrateLocalServerUrl(target, enabledKey, textCompletionUrl) {
    if (Object.hasOwn(target, 'server_url')) {
        return false;
    }

    const url = target[enabledKey] === true ? target.alt_endpoint_url : textCompletionUrl;
    target.server_url = typeof url === 'string' ? url : '';
    delete target[enabledKey];
    delete target.alt_endpoint_url;
    return true;
}

/** Chat Completion source used in place of a removed API. */
export const FALLBACK_CHAT_COMPLETION_SOURCE = 'openrouter';

/**
 * Text Completion types whose server URL the user typed in. Each of them serves an
 * OpenAI-compatible API under /v1, which the Custom Chat Completion source can use.
 */
const LOCAL_TEXT_COMPLETION_TYPES = ['ooba', 'vllm', 'aphrodite', 'tabby', 'koboldcpp', 'llamacpp', 'ollama', 'huggingface', 'generic'];

/** OpenAI-compatible base URLs of the hosted Text Completion services. */
const HOSTED_TEXT_COMPLETION_URLS = {
    togetherai: 'https://api.together.xyz/v1',
    infermaticai: 'https://api.totalgpt.ai/v1',
    featherless: 'https://api.featherless.ai/v1',
    dreamgen: 'https://dreamgen.com/api/openai/v1',
    mancer: 'https://neuro.mancer.tech/oai/v1',
};

/**
 * Keys of a Text Completion connection profile that have no Chat Completion equivalent.
 * `secret-id` stays: the server copies the key it names to the Custom source, with the same ID.
 */
const TEXT_COMPLETION_PROFILE_KEYS = ['preset', 'sysprompt', 'sysprompt-state', 'instruct', 'instruct-state', 'context', 'tokenizer'];

/**
 * Turns a Text Completion server URL into the base URL of its OpenAI-compatible API.
 * @param {unknown} url Server URL
 * @returns {string} URL ending in /v1, or an empty string if there was no URL
 */
function toOpenAiBaseUrl(url) {
    if (typeof url !== 'string' || !url.trim()) {
        return '';
    }

    return url.trim().replace(/\/+$/, '').replace(/\/v1$/i, '') + '/v1';
}

/**
 * Points the Custom Chat Completion source at a new server. Drops the extra headers and body
 * parameters set for the previous Custom server, so they are not sent to the new one.
 * @param {object} chatCompletionSettings Chat Completion settings. Changed in place.
 * @param {string} url Base URL of the new server
 */
function setCustomUrl(chatCompletionSettings, url) {
    chatCompletionSettings.custom_url = url;
    chatCompletionSettings.custom_include_headers = '';
    chatCompletionSettings.custom_include_body = '';
    chatCompletionSettings.custom_exclude_body = '';
}

/**
 * Finds the Chat Completion source, URL and model that replace a Text Completion type.
 * @param {string} type Text Completion type
 * @param {object} textgenSettings Text Completion settings
 * @param {unknown} legacyServerUrl Server URL that very old settings files keep for every type
 * @returns {{ source: string, url: string, model: string }|null} Replacement, or null if there is none
 */
function getChatCompletionReplacement(type, textgenSettings, legacyServerUrl) {
    if (type === 'openrouter') {
        return { source: 'openrouter', url: '', model: textgenSettings.openrouter_model || '' };
    }

    const modelKey = type === 'ooba' ? 'custom_model' : `${type}_model`;
    const model = type === 'huggingface' ? 'tgi' : String(textgenSettings[modelKey] || '');

    if (Object.hasOwn(HOSTED_TEXT_COMPLETION_URLS, type)) {
        return { source: 'custom', url: HOSTED_TEXT_COMPLETION_URLS[type], model };
    }

    if (LOCAL_TEXT_COMPLETION_TYPES.includes(type)) {
        return { source: 'custom', url: toOpenAiBaseUrl(textgenSettings.server_urls?.[type] || legacyServerUrl), model };
    }

    return null;
}

/**
 * Moves a user who was on Text Completion to the Chat Completion source that reaches the same server.
 * @param {object} settings Settings as parsed from settings.json. Changed in place.
 * @returns {string} Message to show the user
 */
function migrateTextCompletion(settings) {
    const textgenSettings = settings.textgenerationwebui_settings ?? {};
    // Very old settings files mark Mancer with a flag of their own.
    const type = settings.api_use_mancer_webui ? 'mancer' : String(textgenSettings.type || 'ooba');
    // Old settings files keep the Chat Completion settings at the top level.
    const chatCompletionSettings = settings.oai_settings ?? settings;
    const replacement = getChatCompletionReplacement(type, textgenSettings, settings.api_server_textgenerationwebui);

    settings.main_api = 'openai';

    if (Number(settings.max_context) > 0) {
        chatCompletionSettings.openai_max_context = Number(settings.max_context);
    }

    if (Number(settings.amount_gen) > 0) {
        chatCompletionSettings.openai_max_tokens = Number(settings.amount_gen);
    }

    if (typeof textgenSettings.streaming === 'boolean') {
        chatCompletionSettings.stream_openai = textgenSettings.streaming;
    }

    if (!replacement) {
        chatCompletionSettings.chat_completion_source = FALLBACK_CHAT_COMPLETION_SOURCE;
        return 'Text Completion is no longer supported. Switched to Chat Completion with OpenRouter. Add an OpenRouter API key, or pick another source, in the API Connections panel.';
    }

    chatCompletionSettings.chat_completion_source = replacement.source;

    if (replacement.source === 'openrouter') {
        chatCompletionSettings.openrouter_model = replacement.model || chatCompletionSettings.openrouter_model;
        return 'Text Completion is no longer supported. Switched to Chat Completion with OpenRouter, using the same model.';
    }

    setCustomUrl(chatCompletionSettings, replacement.url);
    chatCompletionSettings.custom_model = replacement.model;
    return 'Text Completion is no longer supported. Switched to Chat Completion with the Custom (OpenAI-compatible) source, pointed at the same server. Check the URL and model in the API Connections panel.';
}

/**
 * Changes connection profiles saved for Text Completion to use Chat Completion.
 * @param {unknown} profiles Saved connection profiles
 * @returns {boolean} Whether anything changed
 */
function migrateTextCompletionProfiles(profiles) {
    if (!Array.isArray(profiles)) {
        return false;
    }

    let changed = false;

    for (const profile of profiles) {
        if (!profile || typeof profile !== 'object' || profile.mode !== 'tc') {
            continue;
        }

        const api = String(profile.api ?? '').toLowerCase();
        const type = ['kcpp', 'kobold'].includes(api) ? 'koboldcpp' : api === 'openrouter-text' ? 'openrouter' : api;

        profile.mode = 'cc';

        for (const key of TEXT_COMPLETION_PROFILE_KEYS) {
            delete profile[key];
        }

        if (type === 'openrouter') {
            profile.api = 'openrouter';
            delete profile['api-url'];
        } else if (Object.hasOwn(HOSTED_TEXT_COMPLETION_URLS, type)) {
            profile.api = 'custom';
            profile['api-url'] = HOSTED_TEXT_COMPLETION_URLS[type];
        } else if (LOCAL_TEXT_COMPLETION_TYPES.includes(type)) {
            profile.api = 'custom';
            const url = toOpenAiBaseUrl(profile['api-url']);
            url ? profile['api-url'] = url : delete profile['api-url'];
        }

        changed = true;
    }

    return changed;
}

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
        settings.main_api = 'openai';
        const chatCompletionSettings = settings.oai_settings ?? settings;
        chatCompletionSettings.chat_completion_source = 'custom';

        // KoboldCpp serves the same models with an OpenAI-compatible API under /v1. Use its saved URL if there is one,
        // otherwise the KoboldAI Classic URL, which ends in /api.
        const koboldCppUrl = settings.textgenerationwebui_settings?.server_urls?.koboldcpp;
        const classicUrl = settings.kai_settings?.api_server ?? settings.api_server;
        // With neither, the URL is cleared, so the KoboldCpp key is not sent to the previous Custom server.
        setCustomUrl(chatCompletionSettings, toOpenAiBaseUrl(koboldCppUrl) || toOpenAiBaseUrl(typeof classicUrl === 'string' ? classicUrl.trim().replace(/\/+$/, '').replace(/\/api$/i, '') : ''));

        changed = true;
        notices.push('KoboldAI Classic is no longer supported. Switched to Chat Completion with the Custom (OpenAI-compatible) source. KoboldCpp serves the same models; check the server URL in the API Connections panel.');
    }

    if (mainApi === 'textgenerationwebui') {
        notices.push(migrateTextCompletion(settings));
        changed = true;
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

        changed = migrateTextCompletionProfiles(extensionSettings.connectionManager?.profiles) || changed;
    }

    return { changed, notices };
}
