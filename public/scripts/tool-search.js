/** Results that fit less than this part of how well the best one fits are left out. */
const MIN_SHARE = 1 / 3;

/** Words that say nothing about what is searched. */
const FILLER_WORDS = new Set([
    'a', 'an', 'and', 'any', 'are', 'at', 'be', 'by', 'can', 'current', 'do', 'find', 'for', 'from', 'get', 'give', 'how', 'in', 'into', 'is', 'it', 'look', 'me', 'my',
    'need', 'of', 'on', 'or', 'please', 'some', 'that', 'the', 'this', 'to', 'tool', 'up', 'use', 'using', 'want', 'what', 'when', 'where', 'which', 'with', 'you', 'your',
]);

/**
 * @typedef {object} SearchItem Something that can be found.
 * @property {string} names Its names
 * @property {string} description What it is for
 * @property {string} [details] Other text about it
 */

/**
 * @param {string} text Text, or a name like "getWeather" or "get_weather"
 * @returns {string[]} Words that matter, in lower case
 */
function getWords(text) {
    const spaced = text
        .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
        // Chinese and Japanese have no spaces between words, so every character counts
        .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ' $& ');
    const words = spaced.toLowerCase().split(/[^\p{L}\p{N}]+/u);
    return [...new Set(words)].filter(word => word && !FILLER_WORDS.has(word));
}

/** Whether two words are the same, or one is the start of the other, like "image" and "images" */
const isSimilar = (a, b) => a === b || (Math.min(a.length, b.length) > 2 && (a.startsWith(b) || b.startsWith(a)));

/**
 * Finds the items that fit best. A word in the names counts more than one in the other texts.
 * @template {SearchItem} T
 * @param {T[]} items Items to search
 * @param {string} query What is searched, in words
 * @param {number} limit How many items to return at most
 * @returns {T[]} Items that fit, best first
 */
export function searchItems(items, query, limit) {
    const words = getWords(query);
    const scored = items.map(item => {
        const [names, description, details] = [item.names, item.description, item.details ?? ''].map(getWords);
        const count = text => words.filter(word => text.some(x => isSimilar(x, word))).length;
        return { item, score: 3 * count(names) + count(description) + count(details) };
    }).sort((a, b) => b.score - a.score);
    return scored.filter(({ score }) => score > scored[0].score * MIN_SHARE).slice(0, limit).map(({ item }) => item);
}
