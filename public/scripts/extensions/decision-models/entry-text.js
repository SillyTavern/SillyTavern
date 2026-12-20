/**
 * Entries without a condition of their own are judged by what they already have, so that existing lorebooks work without new texts.
 * This module knows neither the settings nor the page.
 */

/** What is used instead of a missing condition */
export const CONDITION_FALLBACKS = Object.freeze({
    /** The keywords by their meaning. The content, if there are none. */
    KEYWORDS: 'keywords',
    CONTENT: 'content',
    BOTH: 'both',
    /** Nothing. The entry is not decided. */
    NONE: 'none',
});

/** Where the text of the entry goes in the prompt */
const ENTRY_PLACEHOLDER = /{{entry}}/gi;

/** Sent with every entry without a condition, so it is short */
export const DEFAULT_FALLBACK_PROMPT = `The latest messages are about this, or the next reply needs to know it. Judge keywords by their meaning: other words, other languages and clear hints count too. A word that only appears by chance does not.

{{entry}}`;

/** Enough to know what an entry is about. Long contents of many entries would cost far more than they help. */
const MAX_CONTENT_LENGTH = 1500;

/** How the secondary keywords change the meaning, by the saved value of `selectiveLogic` */
const SECONDARY_LABELS = Object.freeze({
    0: 'And also any of',
    1: 'But not if all of',
    2: 'But not if any of',
    3: 'And also all of',
});

/**
 * @typedef {object} DescribedEntry World Info entry
 * @property {string[]} [key] Keywords
 * @property {string[]} [keysecondary] Secondary keywords
 * @property {boolean} [selective] Whether the secondary keywords are used
 * @property {number} [selectiveLogic] How they are used
 * @property {string} [content] Content
 */

/**
 * @param {unknown} keys Keywords
 * @returns {string} Keywords in one line
 */
const joinKeys = keys => Array.isArray(keys) ? keys.map(x => String(x).trim()).filter(x => x).join(', ') : '';

/**
 * @param {DescribedEntry} entry Entry
 * @returns {string} Its keywords, or an empty text if there are none
 */
function describeKeywords(entry) {
    const primary = joinKeys(entry.key);
    if (!primary) return '';
    const secondary = entry.selective ? joinKeys(entry.keysecondary) : '';
    const label = SECONDARY_LABELS[entry.selectiveLogic ?? 0];
    return `Keywords: ${primary}${secondary && label ? `\n${label}: ${secondary}` : ''}`;
}

/**
 * @param {DescribedEntry} entry Entry
 * @returns {string} The start of its content, or an empty text if there is none
 */
function describeContent(entry) {
    const content = typeof entry.content === 'string' ? entry.content.trim() : '';
    if (!content) return '';
    return `Content: ${content.length > MAX_CONTENT_LENGTH ? `${content.slice(0, MAX_CONTENT_LENGTH)}…` : content}`;
}

/**
 * Finds out which parts of an entry are used if it has no condition.
 * @param {DescribedEntry} entry Entry
 * @param {string} fallback One of `CONDITION_FALLBACKS`
 * @returns {{keywords: string, content: string}} Texts of the parts. Empty: not used, or not there.
 */
export function getFallbackParts(entry, fallback) {
    const isKnown = Object.values(CONDITION_FALLBACKS).includes(/** @type {any} */ (fallback));
    if (!isKnown || fallback === CONDITION_FALLBACKS.NONE) return { keywords: '', content: '' };
    const keywords = fallback === CONDITION_FALLBACKS.CONTENT ? '' : describeKeywords(entry);
    const content = fallback === CONDITION_FALLBACKS.KEYWORDS && keywords ? '' : describeContent(entry);
    return { keywords, content };
}

/**
 * Writes a condition for an entry that has none.
 * @param {DescribedEntry} entry Entry
 * @param {object} options Options
 * @param {string} options.fallback One of `CONDITION_FALLBACKS`
 * @param {string} [options.prompt] Text around the entry. `{{entry}}` is replaced. Without it, the entry is added at the end.
 * @param {(text: string) => string} [options.substitute] Fills in macros of the prompt
 * @returns {string} Condition, or an empty text if there is nothing to judge by
 */
export function writeFallbackCondition(entry, { fallback, prompt, substitute = text => text }) {
    const { keywords, content } = getFallbackParts(entry, fallback);
    // Only names are filled in. Other macros of an entry can change variables, and must run only if it becomes active.
    const text = [keywords, content].filter(x => x).join('\n').replace(/{{(?:user|char)}}/gi, name => substitute(name));
    if (!text) return '';
    const template = prompt?.trim() || DEFAULT_FALLBACK_PROMPT;
    const parts = template.split(ENTRY_PLACEHOLDER).map(x => substitute(x));
    return (parts.length > 1 ? parts.join(text) : `${parts[0]}\n\n${text}`).trim();
}
