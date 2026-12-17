/**
 * The Advanced Formatting system prompt was removed: it only applied to Text Completion prompts.
 * Chat Completion uses the Main Prompt of the Prompt Manager.
 *
 * This module keeps the names extensions imported, so those extensions still load.
 * @deprecated Use the Main Prompt of the Chat Completion Prompt Manager.
 */

/** @type {object[]} Always empty: system prompt presets are no longer loaded. */
export const system_prompts = [];

/**
 * Does nothing: system prompt presets are no longer loaded.
 * @param {object} [_data] Ignored.
 */
export async function loadSystemPrompts(_data) { }

/**
 * Does nothing: instruct templates are no longer imported.
 * @param {string} [_name] Ignored.
 * @param {object} [_template] Ignored.
 */
export async function checkForSystemPromptInInstructTemplate(_name, _template) { }

/**
 * Does nothing: the system prompt controls and slash commands are gone.
 */
export function initSystemPrompts() { }
