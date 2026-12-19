import { chat, name1 } from '../../script.js';
import { getRegexedString, regex_placement } from '../extensions/regex/engine.js';
import { fitMessages } from './state.js';

/** Characters of chat text in one decision. A decision needs the current scene, not the whole story. */
const MAX_CHAT_LENGTH = 24000;

/**
 * @typedef {object} StateMessage
 * @property {string} speaker Name of who wrote it
 * @property {'user'|'character'} role Whether the user wrote it
 * @property {string} text Text, as the writing model would get it
 */

/**
 * Gets the messages a generation of this type will answer to.
 * When a reply is written again, the old one is left out. When a message is about to be sent, it is already included.
 * @param {number} limit How many messages
 * @param {string} [type] Generation type
 * @returns {StateMessage[]} Messages, oldest first
 */
export function getMessagesForGeneration(limit, type) {
    const replaces = ['swipe', 'regenerate'].includes(type) && chat.length > 0 && !chat[chat.length - 1].is_user;
    const sends = !type || type === 'normal';
    return getRecentMessages(limit, {
        end: replaces ? chat.length - 1 : chat.length,
        pendingInput: sends ? String($('#send_textarea').val() ?? '') : '',
    });
}

/**
 * Gets the latest messages in a short form that a decision can be based on.
 * Hidden messages, reasoning and the prompt are not part of it. Regex scripts for prompts are applied, so what they remove is not sent here either.
 * @param {number} limit How many messages
 * @param {object} [options] Options
 * @param {string} [options.pendingInput] Text the user is about to send, as the newest message
 * @param {number} [options.end] Position in the chat before which to stop. Default: the end.
 * @returns {StateMessage[]} Messages, oldest first
 */
export function getRecentMessages(limit, { pendingInput = '', end = chat.length } = {}) {
    const visible = chat.slice(0, end).filter(x => !x.is_system && typeof x.mes === 'string');
    // Macros stay as they are. Some of them change variables, and they run when the message is sent.
    const pending = pendingInput.trim();
    const offset = pending ? 1 : 0;
    const count = Math.max(0, limit - offset);
    const messages = count === 0 ? [] : visible.slice(-count).map((message, index, list) => ({
        speaker: message.name ?? '',
        role: /** @type {'user'|'character'} */ (message.is_user ? 'user' : 'character'),
        text: getRegexedString(message.mes, message.is_user ? regex_placement.USER_INPUT : regex_placement.AI_OUTPUT, { isPrompt: true, depth: list.length - index - 1 + offset }).trim(),
    }));
    if (pending) messages.push({ speaker: name1, role: 'user', text: pending });
    return fitMessages(messages.filter(x => x.text), MAX_CHAT_LENGTH);
}
