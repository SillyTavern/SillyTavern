/**
 * Deriving instruct and context templates from a model's chat template was removed, with the
 * templates themselves: they only formatted Text Completion prompts.
 *
 * This module keeps the names extensions imported, so those extensions still load.
 * @deprecated Chat Completion servers apply the model's chat template themselves.
 */

/**
 * @param {string} [_chat_template] Ignored.
 * @param {string} [_hash] Ignored.
 * @returns {Promise<{context: null, instruct: null}>} Never finds a template.
 */
export async function deriveTemplatesFromChatTemplate(_chat_template, _hash) {
    return { context: null, instruct: null };
}

/**
 * Binds nothing: models are no longer bound to templates.
 * @param {object} [_power_user] Ignored.
 * @param {string} [_online_status] Ignored.
 * @returns {Promise<boolean>} Always false.
 */
export async function bindModelTemplates(_power_user, _online_status) {
    return false;
}
