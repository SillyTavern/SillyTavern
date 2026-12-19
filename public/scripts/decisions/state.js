/**
 * Keeps the newest messages that fit. An older message is left out as a whole, and only the newest one is shortened if it is too long by itself.
 * This module has no imports and no side effects.
 * @template {{text: string}} T
 * @param {T[]} messages Messages, oldest first
 * @param {number} maxLength Characters for all texts together
 * @returns {T[]} Messages, oldest first
 */
export function fitMessages(messages, maxLength) {
    const result = [];
    let left = maxLength;
    for (const message of messages.slice().reverse()) {
        if (message.text.length > left) {
            // How a message ends says more about what comes next than how it starts.
            if (result.length === 0) result.push({ ...message, text: message.text.slice(-maxLength) });
            break;
        }
        left -= message.text.length;
        result.push(message);
    }
    return result.reverse();
}

/**
 * Shortens a text at the end of a word.
 * @param {string} text Text
 * @param {number} maxLength Characters to keep
 * @returns {string} Text
 */
export function shorten(text, maxLength) {
    const trimmed = text.trim();
    if (trimmed.length <= maxLength) return trimmed;
    const cut = trimmed.slice(0, maxLength);
    const end = cut.search(/\s\S*$/);
    return `${(end > maxLength / 2 ? cut.slice(0, end) : cut).trimEnd()}…`;
}
