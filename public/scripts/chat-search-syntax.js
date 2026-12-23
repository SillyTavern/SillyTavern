/**
 * Chat search operator syntax helpers.
 *
 * The query parser itself lives on the server in src/endpoints/chats.js
 * (parseSearchQuery). This module holds the parts the chat search bar
 * autocomplete needs: the list of completable operators and detection of
 * the operator token under the cursor. It also wires the syntax hint icon
 * next to the search bar, which shows the same operators the autocomplete
 * offers.
 */

import { t } from './i18n.js';
import { escapeHtml } from './utils.js';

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

/**
 * Make the syntax hint icon readable without a mouse. Browsers do not show
 * title tooltips on touch devices, so a click shows the same text as a toast.
 * The interactable class in the markup gives it Tab and Enter support.
 */
export function initChatSearchSyntaxHint() {
    const hintIcon = document.getElementById('select_chat_syntax_hint');
    if (!hintIcon) {
        return;
    }
    hintIcon.addEventListener('click', () => {
        // The title attribute is the only copy of the hint text; i18n
        // replaces it with a translation when the language has one.
        const hint = escapeHtml(hintIcon.title).replaceAll(/\r\n?|\n/g, '<br />');
        toastr.info(hint, t`Chat search syntax`, { escapeHtml: false });
    });
}
