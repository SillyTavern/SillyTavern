import { chat_metadata, characters, getCurrentChatId, getRequestHeaders, name1, saveMetadata, this_chid } from '../../../script.js';
import { selected_group } from '../../group-chats.js';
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

/** @returns {object[]} What was written for the open chat, for its character or for the persona */
export function getNotesHere() {
    const openChat = getOpenChat();
    return (status?.notes ?? []).filter(note => (!note.persona || note.persona === getPersona())
        && (note.scope !== 'chat' || note.isOpenChat)
        && (!['character', 'relationship'].includes(note.scope) || (note.group ?? note.avatar) === (openChat?.group ?? openChat?.avatar)));
}

/** @returns {Promise<import('../../memory.js').MemoryEntry[]>} What is remembered from the open chat, the newest first, and what was written for it */
export async function list() {
    if (!isInUse()) {
        return [];
    }
    const [{ exchanges }] = await Promise.all([request('list', { chat: getOpenChat() }), loadStatus()]);
    return [
        ...exchanges.map(({ state, error: _error, facts, ...source }) => ({ id: source.id, state, texts: facts, source })),
        ...getNotesHere().map(({ id, text, scope }) => ({ id, state: 'ready', texts: [text], source: { id, note: scope } })),
    ];
}

/**
 * @param {string} text Something to remember
 * @param {object} [options]
 * @param {string} [options.scope] One of SCOPES
 * @returns {Promise<string>} Its id, empty if it could not be added
 */
export async function add(text, { scope = 'relationship' } = {}) {
    if (!isInUse() || !String(text ?? '').trim() || !SCOPES.includes(scope)) {
        return '';
    }
    const { id } = await request('note', { text: String(text), scope, chat: getOpenChat(), persona: getPersona() });
    await loadStatus();
    return id;
}

/**
 * @param {string} id Id of a memory
 * @returns {Promise<boolean>} False if there is none with this id
 */
export async function forget(id) {
    if (!status?.settings.enabled || !id) {
        return false;
    }
    const { isFound } = await request('forget', { id: String(id) });
    lastRecall.memories = lastRecall.memories.filter(x => !x.sources.some(source => source.id === id));
    await loadStatus();
    return isFound;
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
    if (!isInUse()) {
        return false;
    }
    await request('learn-chat', { chat: getOpenChat(), learn });
    await loadStatus();
    return true;
}
