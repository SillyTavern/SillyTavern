/**
 * Long-term memory for other extensions, as `SillyTavern.getContext().memory`.
 *
 * The object is always there, also while the extension Long-term Memory is turned off. Then `getState()` returns
 * 'disabled', searches and lists are empty, and changes do nothing and say so. Functions only throw if memory is on,
 * but Hindsight could not be asked.
 */

/**
 * @typedef {'disabled'|'setup'|'off'|'starting'|'problem'|'ready'} MemoryState
 * The extension is turned off, has to be set up first, is set up but switched off, is starting, has a problem, or works.
 */

/**
 * @typedef {object} MemorySource Where a memory comes from
 * @property {string} id What `forget()` needs
 * @property {string} [note] Scope, if the user or an extension has written it
 * @property {string} [avatar] Character of the chat
 * @property {string} [group] Group of the chat, instead of a character
 * @property {string} [file] Name of the chat
 * @property {boolean} [isOpenChat] Whether this is the open chat
 * @property {boolean} [isDeleted] Whether the chat was deleted, but its memories were kept
 * @property {number} [first] Index of the first message
 * @property {number} [last] Index of the last message
 */

/** @typedef {{ text: string, isSummary: boolean, date: string|null, sources: MemorySource[] }} Memory */

/** @typedef {'relationship'|'character'|'persona'|'chat'|'global'} MemoryScope Who knows something that was added */

/**
 * @typedef {object} MemoryEntry One exchange of the open chat, or one thing that was added
 * @property {string} id What `forget()` needs
 * @property {'ready'|'resting'|'waiting'|'retaining'|'failed'} state Whether it is learned already
 * @property {string[]} texts What is remembered
 * @property {MemorySource} source Where it comes from
 */

/**
 * @typedef {object} ChatMemorySettings
 * @property {'shared'|'branch'|'isolated'|'off'} mode Which memories the chat knows and who knows its own
 * @property {boolean} learn Whether something new is learned from it. A private chat knows the others, but does not learn
 */

/**
 * @typedef {object} MemoryProvider
 * @property {() => MemoryState} getState State of the memory
 * @property {(query: string, options?: { maxTokens?: number }) => Promise<Memory[]>} search Finds what the open chat may know
 * @property {() => Memory[]} getUsed Memories that were added to the prompt of the last reply
 * @property {() => Promise<MemoryEntry[]>} list What is remembered from the open chat and what was added for it
 * @property {(text: string, options?: { scope?: MemoryScope }) => Promise<string>} add Adds a memory. Returns its id, empty if it could not be added
 * @property {(id: string) => Promise<boolean>} forget Deletes a memory. An exchange is not learned again. Returns false if there is none with this id
 * @property {() => ChatMemorySettings|null} getChat Settings of the open chat, null if it has none yet
 * @property {(changes: Partial<ChatMemorySettings>) => Promise<boolean>} setChat Changes the settings of the open chat. Returns false if that was not possible
 */

/** @type {MemoryProvider|null} */
let provider = null;

/** @param {MemoryProvider} value The extension that does the work */
export function setMemoryProvider(value) {
    provider = value;
}

/** @type {Readonly<MemoryProvider>} */
export const memory = Object.freeze({
    getState: () => provider?.getState() ?? 'disabled',
    search: async (query, options) => await provider?.search(query, options) ?? [],
    getUsed: () => provider?.getUsed() ?? [],
    list: async () => await provider?.list() ?? [],
    add: async (text, options) => await provider?.add(text, options) ?? '',
    forget: async id => await provider?.forget(id) ?? false,
    getChat: () => provider?.getChat() ?? null,
    setChat: async changes => await provider?.setChat(changes) ?? false,
});
