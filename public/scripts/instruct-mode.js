/**
 * Instruct templates were removed: they only formatted Text Completion prompts, and OniTavern only
 * uses Chat Completion, which builds its prompt with the Prompt Manager.
 *
 * This module keeps the names extensions imported, so those extensions still load. The presets
 * list is empty, selecting or loading templates does nothing, and the formatting functions return
 * plain, non-instruct text.
 * @deprecated Use the Chat Completion Prompt Manager.
 */

/** @type {object[]} Always empty: instruct templates are no longer loaded. */
export const instruct_presets = [];

export const names_behavior_types = {
    NONE: 'none',
    FORCE: 'force',
    ALWAYS: 'always',
};

export const force_output_sequence = {
    FIRST: 1,
    LAST: 2,
};

/**
 * Does nothing: instruct templates are no longer loaded.
 * @param {object} [_data] Ignored.
 */
export async function loadInstructMode(_data) { }

/**
 * Does nothing: models are no longer bound to templates.
 */
export function updateBindModelTemplatesState() { }

/**
 * Does nothing: context templates are no longer used.
 * @param {string} _preset Ignored.
 * @param {object} [_options] Ignored.
 */
export function selectContextPreset(_preset, _options = {}) { }

/**
 * Does nothing: instruct templates are no longer used.
 * @param {string} _preset Ignored.
 * @param {object} [_options] Ignored.
 */
export function selectInstructPreset(_preset, _options = {}) { }

/**
 * Selects nothing: instruct templates are no longer used.
 * @param {string} _modelId Ignored.
 * @returns {boolean} Always false.
 */
export function autoSelectInstructPreset(_modelId) {
    return false;
}

/**
 * @param {object} [_options] Ignored.
 * @returns {string[]} Always empty: there are no instruct sequences to stop on.
 */
export function getInstructStoppingSequences(_options = {}) {
    return [];
}

/**
 * Formats a chat message as plain text, without instruct sequences.
 * @param {string} name Speaker name.
 * @param {string} mes Message text.
 * @param {boolean} _isUser Ignored.
 * @param {boolean} isNarrator Is the message from the narrator.
 * @returns {string} `name: mes` and a newline, or the message and a newline for the narrator or a message without a name.
 */
export function formatInstructModeChat(name, mes, _isUser, isNarrator) {
    return isNarrator || !name ? `${mes}\n` : `${name}: ${mes}\n`;
}

/**
 * @param {string} storyString Story string.
 * @returns {string} The story string unchanged.
 */
export function formatInstructModeStoryString(storyString) {
    return storyString || '';
}

/**
 * @param {string[]} mesExamplesArray Example message blocks.
 * @returns {string[]} The example message blocks unchanged.
 */
export function formatInstructModeExamples(mesExamplesArray) {
    return mesExamplesArray;
}

/**
 * Formats the last prompt line without instruct sequences.
 * @param {string} _name Ignored.
 * @param {boolean} isImpersonate Is generation in impersonation mode.
 * @param {string} promptBias Prompt bias.
 * @returns {string} The prompt bias, or an empty string when impersonating.
 */
export function formatInstructModePrompt(_name, isImpersonate, promptBias) {
    return isImpersonate ? '' : (promptBias || '');
}

/**
 * @param {object} [_env] Ignored.
 * @returns {import('./macros.js').Macro[]} Always empty. The instruct macros are registered with the macro engine and in macros.js, and return an empty string.
 */
export function getInstructMacros(_env) {
    return [];
}
