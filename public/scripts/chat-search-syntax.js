/**
 * Chat search operator syntax helpers.
 *
 * The query parser itself lives on the server in src/endpoints/chats.js
 * (parseSearchQuery). This module holds the parts the chat search bar
 * autocomplete needs: the list of completable operators and detection of
 * the operator token under the cursor.
 */

/**
 * Search operators the chat search autocomplete can offer.
 * Add new operators here; the autocomplete picks them up automatically.
 * Descriptions are user-visible text (English is the translation key).
 */
export const CHAT_SEARCH_OPERATORS = Object.freeze([
    Object.freeze({ name: 'target:content', description: 'Search chat messages only' }),
    Object.freeze({ name: 'target:title', description: 'Search chat names only' }),
]);

/**
 * Get the token being typed at the cursor position.
 * A token is a run of characters ending at the cursor that contains no
 * whitespace and no quotes, since quotes start exact phrases in queries.
 * @param {string} text The full query text.
 * @param {number} cursorIndex The cursor position within the text.
 * @returns {string} The token under the cursor, or an empty string.
 */
export function getOperatorTokenAt(text, cursorIndex) {
    const beforeCursor = text.slice(0, Math.max(0, cursorIndex));
    const match = /[^\s"]*$/.exec(beforeCursor);
    return match[0];
}

/**
 * Whether any operator name starts with the token (case-insensitive).
 * @param {string} token The token under the cursor.
 * @returns {boolean}
 */
export function isOperatorPrefix(token) {
    const lower = token.toLowerCase();
    return CHAT_SEARCH_OPERATORS.some(operator => operator.name.startsWith(lower));
}
