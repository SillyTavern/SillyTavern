import { debounce_timeout } from './constants.js';
import { debounce } from './utils.js';

/** How far from its end, in pixels, the chat still counts as scrolled to the bottom. */
const BOTTOM_THRESHOLD = 5;

/**
 * @typedef {object} ChatAnchor
 * @property {Element} element A message or a part of its text
 * @property {number} past How much of it is scrolled past the top of the chat, in pixels. Negative if it begins below.
 * @property {number} height Its height at that time
 */

/**
 * Finds what is at the top of the visible part of the chat.
 * @param {HTMLElement} chat The chat element
 * @returns {ChatAnchor[]} The paragraph and the message it is in, as the message may be drawn again later
 */
function findAnchors(chat) {
    const top = chat.getBoundingClientRect().top;
    const firstVisible = (elements) => Array.from(elements).find(element => element.getBoundingClientRect().bottom > top);
    const message = firstVisible(chat.querySelectorAll(':scope > .mes'));
    const paragraph = message && firstVisible(message.querySelectorAll('.mes_text > *'));
    return [paragraph, message].filter(Boolean).map((element) => {
        const rect = element.getBoundingClientRect();
        return { element, past: top - rect.top, height: rect.height };
    });
}

/**
 * Keeps what is being read in view when the chat gets wider or narrower, for example when a phone is turned.
 * Every line breaks anew then, so the same scroll position would show other messages.
 * @param {HTMLElement} chat The chat element
 */
export function keepPlaceOnWidthChange(chat) {
    let width = chat.clientWidth;
    let isAtBottom = true;
    /** @type {ChatAnchor[]} */
    let anchors = [];

    const rememberPlace = () => {
        // The lines have moved already, so the last known place is the right one.
        if (chat.clientWidth !== width) return;
        isAtBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < BOTTOM_THRESHOLD;
        anchors = isAtBottom ? [] : findAnchors(chat);
    };

    const returnToPlace = () => {
        if (isAtBottom) {
            chat.scrollTop = chat.scrollHeight;
            return;
        }
        const anchor = anchors.find(({ element }) => element.getClientRects().length > 0);
        if (!anchor) return;
        const rect = anchor.element.getBoundingClientRect();
        // The same words are as far into the paragraph as before, in proportion to its height.
        const past = anchor.past > 0 ? anchor.past * rect.height / anchor.height : anchor.past;
        chat.scrollTop += rect.top + past - chat.getBoundingClientRect().top;
    };

    chat.addEventListener('scroll', debounce(rememberPlace, debounce_timeout.quick), { passive: true });
    new ResizeObserver(() => {
        // It has no width while it is hidden.
        if (!chat.clientWidth || chat.clientWidth === width) return;
        returnToPlace();
        width = chat.clientWidth;
    }).observe(chat);
}
