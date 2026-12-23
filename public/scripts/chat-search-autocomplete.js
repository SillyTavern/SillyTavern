import { AutoComplete, AUTOCOMPLETE_STATE } from './autocomplete/AutoComplete.js';
import { AutoCompleteNameResult } from './autocomplete/AutoCompleteNameResult.js';
import { SimpleAutoCompleteOption } from './autocomplete/EnhancedMacroAutoCompleteOption.js';
import { CHAT_SEARCH_OPERATORS, getOperatorTokenAt, isOperatorPrefix } from './chat-search-syntax.js';
import { translate } from './i18n.js';
import { power_user } from './power-user.js';

/**
 * Autocomplete for the chat search operators ("use quotes", OR, -exclude,
 * target:). Reuses the AutoComplete framework so it looks and behaves like
 * the macro and slash command autocompletes.
 */

/** Short tokens don't trigger completion, same idea as the MIN_LENGTH autocomplete setting. */
const OPERATOR_TRIGGER_MIN_LENGTH = 3;

/**
 * Initialize the chat search operator autocomplete.
 * The search bar is static markup, so this only needs to run once at startup.
 * @returns {AutoComplete|undefined} The autocomplete instance, or undefined if the search bar is missing.
 */
export function initChatSearchAutoComplete() {
    const searchInput = /** @type {HTMLInputElement} */ (document.querySelector('#select_chat_search'));
    if (!searchInput) {
        return;
    }

    const checkIfActivate = () => {
        if (power_user.stscript.autocomplete.state === AUTOCOMPLETE_STATE.DISABLED) {
            return false;
        }
        const token = getOperatorTokenAt(searchInput.value, searchInput.selectionStart);
        return token.length >= OPERATOR_TRIGGER_MIN_LENGTH && isOperatorPrefix(token);
    };

    const getNameAt = async (text, index) => {
        const token = getOperatorTokenAt(text, index);
        if (!token || !isOperatorPrefix(token)) {
            return null;
        }
        const optionList = CHAT_SEARCH_OPERATORS.map(operator => {
            const option = new SimpleAutoCompleteOption({
                name: operator.name,
                description: translate(operator.description),
                type: 'chat-search-operator',
            });
            // Operators are literal syntax: only exact (case-insensitive) prefixes of the full name match.
            option.matchProvider = (input) => operator.name.startsWith(input.toLowerCase());
            // Insert the operator with a trailing space, ready for the search terms.
            option.valueProvider = () => `${operator.name} `;
            option.makeSelectable = true;
            return option;
        });
        return new AutoCompleteNameResult(token, index - token.length, optionList);
    };

    return new AutoComplete(searchInput, checkIfActivate, getNameAt, true);
}
