import { AutoComplete, AUTOCOMPLETE_STATE } from './autocomplete/AutoComplete.js';
import { AutoCompleteNameResult } from './autocomplete/AutoCompleteNameResult.js';
import { SimpleAutoCompleteOption } from './autocomplete/EnhancedMacroAutoCompleteOption.js';
import { CHAT_SEARCH_OPERATORS, getOperatorTokenAt, isOperatorPrefix } from './chat-search-syntax.js';
import { translate } from './i18n.js';
import { power_user } from './power-user.js';

/**
 * Autocomplete for the chat search operators ("use quotes", OR, -exclude,
 * target:). Reuses the AutoComplete framework so it looks and behaves like
 * the macro and slash command autocompletes, anchored below the search input.
 */

/** Short tokens don't trigger completion, same idea as the MIN_LENGTH autocomplete setting. */
const OPERATOR_TRIGGER_MIN_LENGTH = 3;

/**
 * The search bar is a short single-line field inside the chat popup, so the
 * generic floating layout (a wide list that follows the keyboard cursor) looks
 * detached from the field. This variant exposes the input's measured rect as
 * CSS vars, and .chat-search-autocomplete in style.css anchors the dropdown
 * below the input, at the input's width.
 */
class ChatSearchAutoComplete extends AutoComplete {
    /**
     * @param {HTMLTextAreaElement|HTMLInputElement} textarea The input to receive autocomplete.
     * @param {() => boolean} checkIfActivate Function should return true only if under the current conditions, autocomplete should display.
     * @param {(text: string, index: number) => Promise<AutoCompleteNameResult>} getNameAt Function providing the operator options at index in text.
     */
    constructor(textarea, checkIfActivate, getNameAt) {
        super(textarea, checkIfActivate, getNameAt);
        this.domWrap.classList.add('chat-search-autocomplete');
        this.detailsWrap.classList.add('chat-search-autocomplete');
    }

    /**
     * Keep the anchor vars in sync with the input's position. Besides the base
     * render and window-resize triggers, initChatSearchAutoComplete also re-runs
     * this when the search popup's results move the input.
     */
    updatePosition() {
        this.setAnchorVars(this.domWrap);
        this.setAnchorVars(this.detailsWrap);
        super.updatePosition();
    }

    /**
     * The base class anchors the details hint above the input, which the search
     * bar has no room for when the popup is tall: the hint would overflow onto
     * the results list. Anchor it below the input, like the operator list.
     */
    updateDetailsPosition() {
        this.setAnchorVars(this.detailsWrap);
    }

    /**
     * Set the CSS vars that .chat-search-autocomplete in style.css uses to anchor
     * an overlay below the search input, at the input's width.
     * @param {HTMLElement} element Overlay wrapper to anchor.
     */
    setAnchorVars(element) {
        const rect = this.textarea.getBoundingClientRect();
        element.style.setProperty('--searchAcLeft', `${rect.left}px`);
        element.style.setProperty('--searchAcRight', `${window.innerWidth - rect.right}px`);
        element.style.setProperty('--searchAcTop', `${rect.bottom}px`);
    }
}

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

    const autoComplete = new ChatSearchAutoComplete(searchInput, checkIfActivate, getNameAt);

    // Results render asynchronously: the popup grows and pushes the input up.
    // Re-anchor the overlay so it doesn't stay behind at the input's old position.
    const chatPopup = document.querySelector('#select_chat_popup');
    if (chatPopup) {
        new ResizeObserver(() => {
            if (autoComplete.isActive) {
                autoComplete.updatePositionDebounced();
            }
        }).observe(chatPopup);
    }

    return autoComplete;
}
