/**
 * Text Completion was removed: OniTavern only uses Chat Completion. Saved Text Completion
 * settings move to the Chat Completion source that reaches the same server (see removed-apis.js).
 *
 * This module keeps the names extensions imported most, with empty values, so those extensions
 * still load. Generating with them throws.
 * @deprecated Use the Chat Completion settings in openai.js.
 */

const TEXT_COMPLETION_REMOVED = 'Text Completion is no longer supported. Use Chat Completion instead.';

/** Types of the removed Text Completion API. */
export const textgen_types = {
    OOBA: 'ooba',
    MANCER: 'mancer',
    VLLM: 'vllm',
    APHRODITE: 'aphrodite',
    TABBY: 'tabby',
    KOBOLDCPP: 'koboldcpp',
    TOGETHERAI: 'togetherai',
    LLAMACPP: 'llamacpp',
    OLLAMA: 'ollama',
    INFERMATICAI: 'infermaticai',
    DREAMGEN: 'dreamgen',
    OPENROUTER: 'openrouter',
    FEATHERLESS: 'featherless',
    HUGGINGFACE: 'huggingface',
    GENERIC: 'generic',
};

/** Empty Text Completion settings. No type is selected and no server URL is saved. */
export const textgenerationwebui_settings = {
    type: '',
    server_urls: {},
};

/** @type {string[]} */
export const textgenerationwebui_presets = [];

/** @type {string[]} */
export const textgenerationwebui_preset_names = [];

/** @type {string[]} */
export const textgenerationwebui_banned_in_macros = [];

/** @type {string[]} */
export const setting_names = [];

/** @type {Record<string, string>} */
export const SERVER_INPUTS = {};

/**
 * @returns {string} Always an empty string: there is no Text Completion server.
 */
export function getTextGenServer() {
    return '';
}

/**
 * @returns {undefined} Always undefined: there is no Text Completion model.
 */
export function getTextGenModel() {
    return undefined;
}

/**
 * @returns {boolean} Always false.
 */
export function isJsonSchemaSupported() {
    return false;
}

/** @returns {never} */
export function createTextGenGenerationData() {
    throw new Error(TEXT_COMPLETION_REMOVED);
}

/** @returns {Promise<never>} */
export async function getTextGenGenerationData() {
    throw new Error(TEXT_COMPLETION_REMOVED);
}

/** @returns {Promise<never>} */
export async function generateTextGenWithStreaming() {
    throw new Error(TEXT_COMPLETION_REMOVED);
}
