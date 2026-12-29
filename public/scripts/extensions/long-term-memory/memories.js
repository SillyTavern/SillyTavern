import { moment } from '../../../lib.js';
import { chat_metadata, characters, getCurrentChatId, getRequestHeaders, name1, saveMetadata, this_chid } from '../../../script.js';
import { selected_group } from '../../group-chats.js';
import { t } from '../../i18n.js';
import { user_avatar } from '../../personas.js';
import { power_user } from '../../power-user.js';

/** Everything that the interface, the slash commands and `getContext().memory` do with the memories on the server. */

/** Key of the settings, the prompt, and the choice for a chat in `chat_metadata`. The server reads the latter from the chat file. */
export const KEY = 'long_term_memory';
export const CHAT_MODES = ['shared', 'branch', 'isolated', 'off'];
export const SCOPES = ['relationship', 'character', 'persona', 'chat', 'global'];
const DEFAULT_SEARCH_TOKENS = 400;

/** Last answer of the server about its state. Null if it did not answer */
export let status = null;
/** Memories that were used for the last reply, and the chat they were used in */
let lastRecall = { chatId: null, memories: [], problem: '' };

/**
 * Runs something that the user asked for, and tells them if it did not work.
 * @param {() => Promise<any>} action Action
 */
export async function attempt(action) {
    try {
        await action();
    } catch (error) {
        console.error('Long-term Memory:', error);
        toastr.error(error.message, t`Long-term Memory`);
    }
}

/**
 * @param {string} path Route
 * @param {object} [body] JSON body
 * @returns {Promise<any>} Answer. Throws with a message for the user if it did not work
 */
export async function request(path, body = {}) {
    const response = await fetch(`/api/memory/${path}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        throw new Error(data?.error ?? response.statusText);
    }
    return data;
}

/** Asks the server for its state. */
export async function loadStatus() {
    try {
        status = await request('status', { chat: getOpenChat() });
    } catch (error) {
        console.warn('Long-term Memory:', error);
        status = null;
    }
}

/** @returns {{ avatar?: string, group?: string, file: string }|null} The open chat */
export function getOpenChat() {
    const file = getCurrentChatId();
    if (!file) {
        return null;
    }
    return selected_group ? { group: String(selected_group), file } : { avatar: characters[this_chid].avatar, file };
}

/** @returns {string} Identity of the persona, in the form in which the server reads it from the messages */
export function getPersona() {
    return user_avatar in power_user.personas ? `avatar:${user_avatar}` : `name:${name1}`;
}

/** @returns {boolean} Whether memory is on and there is a chat to use it in */
export const isInUse = () => !!status?.settings.enabled && !!getOpenChat();

/** @returns {boolean} Whether the user has to do something before memory can be used */
export function needsSetup() {
    const { local, url, model, extract } = status.settings;
    return local ? status.installation.state !== 'installed' || (!model && extract) : !url;
}

/** @returns {import('../../memory.js').MemoryState} State of the memory */
export function getState() {
    if (!status) {
        return 'problem';
    }
    if (needsSetup()) {
        return 'setup';
    }
    if (!status.settings.enabled) {
        return 'off';
    }
    return status.isStarting ? 'starting' : status.problem ? 'problem' : 'ready';
}

/** @returns {typeof lastRecall} What was used for the last reply in this chat */
export function getLastRecall() {
    return lastRecall.chatId === getCurrentChatId() ? lastRecall : { chatId: null, memories: [], problem: '' };
}

/** @returns {typeof lastRecall} Place for what is used in the next reply */
export function startRecall() {
    return lastRecall = { chatId: getCurrentChatId(), memories: [], problem: '' };
}

/**
 * @param {string} query Text to find memories for
 * @param {object} [options]
 * @param {number} [options.maxTokens] How much to return
 * @returns {Promise<import('../../memory.js').Memory[]>} What the open chat may know about it
 */
export async function search(query, { maxTokens = DEFAULT_SEARCH_TOKENS } = {}) {
    if (!isInUse() || !String(query).trim()) {
        return [];
    }
    // Nothing is in the prompt already, so all of it counts.
    const { memories } = await request('recall', { chat: getOpenChat(), persona: getPersona(), query: String(query), contextStart: Number.MAX_SAFE_INTEGER, maxTokens });
    return memories;
}

/**
 * @param {object} [options]
 * @param {'known'|'chat'|'all'} [options.from] What the open chat may know, what comes from it, or everything
 * @param {number} [options.limit] How many entries to return, everything if not set
 * @returns {Promise<import('../../memory.js').MemoryEntry[]>} What is remembered, the newest first
 */
export async function list({ from = 'known', limit } = {}) {
    if (!status?.settings.enabled) {
        return [];
    }
    const { entries, problem } = await request('list', { chat: getOpenChat(), persona: getPersona(), from, limit });
    if (problem) {
        throw new Error(problem);
    }
    return entries.map(({ source, state, facts }) => ({ id: source.id, state, facts, source }));
}

/**
 * @param {string} text Something to remember
 * @param {object} [options]
 * @param {string} [options.scope] One of SCOPES
 * @param {boolean} [options.isPinned] Whether it is always in the prompt
 * @returns {Promise<string>} Its id, empty if it could not be added
 */
export async function add(text, { scope = 'relationship', isPinned = false } = {}) {
    if (!status?.settings.enabled || !String(text ?? '').trim() || !SCOPES.includes(scope)) {
        return '';
    }
    const { id } = await request('note', { text: String(text), scope, isPinned, chat: getOpenChat(), persona: getPersona() });
    await loadStatus();
    return id;
}

/**
 * @param {string} id Id of a memory
 * @param {object} changes What to change
 * @param {string} [changes.text] New text
 * @param {boolean} [changes.isPinned] Whether it is always in the prompt
 * @param {string} [changes.scope] One of SCOPES. Something that was learned does not depend on its chat any more with this
 * @returns {Promise<string>} Its id from now on, empty if it could not be changed
 */
export async function edit(id, { text, isPinned, scope }) {
    const isEmpty = text !== undefined && !String(text).trim();
    if (!status?.settings.enabled || !id || isEmpty || (scope !== undefined && !SCOPES.includes(scope))) {
        return '';
    }
    const { id: newId } = await request('edit', { id: String(id), text, isPinned, scope, chat: getOpenChat(), persona: getPersona() });
    if (newId) {
        lastRecall.memories.filter(x => x.id === id).forEach(x => Object.assign(x, { id: newId, text: text ?? x.text, isPinned: isPinned ?? x.isPinned }));
    }
    await loadStatus();
    return newId;
}

/**
 * @param {string} id Id of a memory, or of an exchange with everything that it says
 * @returns {Promise<boolean>} False if there is none with this id
 */
export async function forget(id) {
    if (!status?.settings.enabled || !id) {
        return false;
    }
    const { isFound } = await request('forget', { id: String(id) });
    lastRecall.memories = lastRecall.memories.filter(x => x.id !== id && !x.sources.some(source => source.id === id));
    await loadStatus();
    return isFound;
}

/**
 * @param {string} id Id of something that was just forgotten
 * @returns {Promise<boolean>} False if it can't be brought back any more
 */
export async function restore(id) {
    const { isFound } = await request('restore', { id });
    await loadStatus();
    return isFound;
}

/**
 * @param {number} tokens About how many tokens the language model needs, 0 if none is used
 * @returns {string} What to tell the user before something is learned
 */
export function describeUsage(tokens) {
    const amount = new Intl.NumberFormat(moment.locale(), { notation: 'compact', maximumSignificantDigits: 2 }).format(tokens);
    return tokens ? t`Estimated usage: ~${amount} tokens. This may incur usage charges.` : '';
}

/**
 * Learns again what is missing in Hindsight, or was learned by an older version of SillyTavern.
 * @returns {Promise<number>} Number of exchanges
 */
export async function setRelearned() {
    if (!status?.settings.enabled) {
        return 0;
    }
    const { count } = await request('relearn');
    await loadStatus();
    return count;
}

/**
 * Cancels what is still waiting after the user wanted to learn the whole chat, or to relearn something.
 * @returns {Promise<number>} Number of exchanges
 */
export async function cancelLearning() {
    if (!status?.settings.enabled) {
        return 0;
    }
    const { count } = await request('cancel-learning');
    await loadStatus();
    return count;
}

/** @returns {import('../../memory.js').ChatMemorySettings|null} How the open chat takes part, null if that is not known yet */
export function getChat() {
    return isInUse() && status.chat ? { mode: status.chat.mode, learn: status.chat.learns } : null;
}

/**
 * @param {Partial<import('../../memory.js').ChatMemorySettings>} changes What to change
 * @returns {Promise<boolean>} False if that was not possible
 */
export async function setChat(changes) {
    const current = getChat();
    // A chat without memory does not learn. When it gets one again, what was chosen before applies.
    const learnsNow = current?.mode === 'off' ? chat_metadata[KEY]?.learn ?? true : current?.learn;
    const { mode, learn } = { ...current, learn: learnsNow, ...changes };
    if (!current || !CHAT_MODES.includes(mode) || typeof learn !== 'boolean') {
        return false;
    }
    chat_metadata[KEY] = { mode, learn, chat: chat_metadata.integrity };
    await saveMetadata();
    await request('open', { chat: getOpenChat() });
    await loadStatus();
    return true;
}

/**
 * Learns the open chat from its beginning, or forgets all of it.
 * @param {boolean} learn Whether to learn or to forget
 * @returns {Promise<boolean>} False if that was not possible
 */
export async function setChatLearned(learn) {
    if (!isInUse() || (learn && !getChat()?.learn)) {
        return false;
    }
    await request('learn-chat', { chat: getOpenChat(), learn });
    await loadStatus();
    return true;
}
