import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { getChatData } from '../endpoints/chats.js';
import { isPathUnderParent, tryParse } from '../util.js';
import { getFactText, HindsightClient, HindsightError } from './hindsight.js';
import { createBankId, MemoryStore } from './store.js';
import { CHAT_MODE, estimateTokens, getCharacterTag, getChatLearns, getChatMode, getChatTag, getChatUnits, getPersonaTag, getRelationshipTag, GLOBAL_TAG, LEARNING_VERSION, shortHash } from './units.js';

/** @typedef {import('./store.js').ChatRef} ChatRef */
/** @typedef {import('./store.js').SavedChat} SavedChat */
/** @typedef {import('./store.js').MemoryNote} MemoryNote */
/** @typedef {import('./store.js').MemoryFact} MemoryFact */
/** @typedef {Omit<import('./units.js').MemoryUnit, 'text'|'context'|'people'> & { tokens: number }} UnitInfo */

/**
 * @typedef {object} ChatView What the saved file of a chat says right now
 * @property {string} stamp Changes when the file changes
 * @property {string} mode One of CHAT_MODE
 * @property {boolean} learns Whether something new is learned from it
 * @property {UnitInfo[]} units
 * @property {number} changed When the file was last changed
 * @property {boolean} unreadable Whether the file exists but can't be read
 */

/**
 * @typedef {object} WantedMemory A memory that should exist
 * @property {string} tag Scope to keep it under in Hindsight
 * @property {string|null} persona Persona that it belongs to
 * @property {{ id: string, unit: UnitInfo }[]} holders Chats that contain it
 * @property {MemoryFact} [fact] The fact, if the user has decided what its exchange says
 * @property {string} [noteId] Id of the note
 * @property {MemoryNote} [note] The note, if the user wrote it
 */

/**
 * @typedef {object} MemoryEntry One exchange or note, for the interface
 * @property {object} source Where it comes from
 * @property {'ready'|'resting'|'waiting'|'retaining'|'failed'} state Whether it is learned already
 * @property {string} error Why the last attempt to learn it failed
 * @property {{ id: string, text: string, isPinned: boolean, isEdited: boolean }[]} facts What is remembered
 */

/**
 * @typedef {object} MemoryList Part of the memories, for the interface
 * @property {MemoryEntry[]} entries Exchanges and notes
 * @property {string} problem Why what was learned is missing, empty if nothing is
 * @property {boolean} isComplete Whether everything was looked at. Otherwise, only the entries are right, and not the numbers
 * @property {boolean} hasMore Whether there are more entries than these
 * @property {number} count Number of memories, also of those that are not returned
 * @property {number} empty Number of exchanges with nothing worth remembering
 * @property {string[]} pinned Texts of everything that is pinned, also if it is not what the user is looking for
 * @property {string[]} owners Characters and groups that have memories, see `getOwnerKey()`
 * @property {string[]} personas Personas that have memories
 */

/** @typedef {{ noteId?: string, unit?: UnitInfo, chat?: string, documentId?: string }} FoundMemory A note, or an exchange with one of its chats and documents */

/** The last exchange of an open chat is often swiped or edited. It is learned when the chat goes on, is left, or rests this long. */
const SETTLE_TIME = 10 * 60 * 1000;
/** A chat that began before this is not new any more, even if it was not seen until now. */
const MAX_AGE_OF_NEW_CHAT = 24 * 60 * 60 * 1000;
/** How often to look whether Hindsight is done. */
const POLL_TIME = 2000;
const RETRY_TIME = 5000;
const MAX_RETRY_TIME = 5 * 60 * 1000;
/** Summaries need about as many tokens as learning, see the hint of the setting. */
const SUMMARY_FACTOR = 2;
/** Documents that are learned at the same time. Each one costs at least one request to a language model. */
const MAX_LEARNING = 4;
/** Observations are updated after this many changes, or when the chat rests. */
const CONSOLIDATE_AFTER = 5;
const RECALL_TIMEOUT = 8000;
/** The first search after Hindsight was started also loads its search model. */
const FIRST_RECALL_TIMEOUT = 60 * 1000;
/** Part of what Hindsight finds is not for this chat, so ask for more than needed. */
const RECALL_RESERVE = 4;
const CHARACTERS_PER_TOKEN = 3.5;
/** With more scopes than this, it is better to ask for everything. They are sent in the address. */
const MAX_LISTED_SCOPES = 20;
/** Up to this many documents are asked for one by one. For more of them, it is faster to ask for everything. */
const MAX_SINGLE_DOCUMENTS = 100;
const DOCUMENT_REQUESTS = 8;
/** What was learned stays in memory for this long after it was listed, so that searching and scrolling is fast. */
const KEEP_TEXTS = 10 * 60 * 1000;
/** What was forgotten can be restored until this many others are, or until SillyTavern is closed. */
const MAX_RESTORABLE = 100;

const delayAfter = tries => Math.min(RETRY_TIME * 2 ** (tries - 1), MAX_RETRY_TIME);

/**
 * Gets the id of something that an exchange or a note says. With another text it is another id. So the old text is
 * deleted and not found any more, like a message that was edited.
 * @param {string} source Source of the unit, or id of the note
 * @param {string} text Text
 * @returns {string} Id. Also the id of the document in Hindsight, if the user decided about the text
 */
const getFactId = (source, text) => `${source}-${shortHash(text)}`;

const createNoteId = () => `note-${shortHash(crypto.randomUUID())}`;

/**
 * Sorts what a search found by its meaning. Hindsight mixes that with a search for words, where "I", "my" and "today"
 * put many memories first that have nothing to do with it.
 * @param {object[]} results Results in the order of Hindsight
 * @returns {object[]} The most similar first. In the same order if Hindsight does not tell how similar they are
 */
function sortByMeaning(results) {
    const getSimilarity = x => x.scores?.semantic ?? 0;
    return [...results].sort((a, b) => getSimilarity(b) - getSimilarity(a));
}

/**
 * Mixes what two searches found. The first one counts double.
 * @param {object[][]} lists Results of each search, the most relevant first
 * @returns {object[]} All results, each one once
 */
function mergeResults([first, second = []]) {
    const merged = new Map();
    for (let i = 0; i < Math.max(first.length / 2, second.length); i++) {
        [first[i * 2], first[i * 2 + 1], second[i]].filter(x => x && !merged.has(x.id)).forEach(x => merged.set(x.id, x));
    }
    return [...merged.values()];
}

/**
 * @param {{ avatar?: string, group?: string }} owner Character or group
 * @returns {string} Key of it, empty if there is none
 */
const getOwnerKey = ({ avatar, group }) => group ? `group:${group}` : avatar ? `avatar:${avatar}` : '';
const isSameOwner = (a, b) => a.group || b.group ? a.group === b.group : a.avatar === b.avatar;
const isSameChat = (a, b) => a.file === b.file && isSameOwner(a, b);

/**
 * Reads the id of a chat from the first line of its file. Not with a stream: Windows can't replace a file that is open
 * somewhere, so saving the chat would fail.
 * @param {string} file Path of the chat file
 * @returns {string|undefined} Id, if there is one
 */
function readIntegrity(file) {
    const descriptor = fs.openSync(file, 'r');
    try {
        const chunks = [];
        for (let chunk = null; !chunk || (chunk.length && !chunk.includes('\n')); chunks.push(chunk)) {
            const buffer = Buffer.alloc(64 * 1024);
            chunk = buffer.subarray(0, fs.readSync(descriptor, buffer));
        }
        return tryParse(Buffer.concat(chunks).toString('utf8').split('\n')[0])?.chat_metadata?.integrity;
    } finally {
        fs.closeSync(descriptor);
    }
}

/**
 * Keeps the memories of one user in line with the saved chats.
 *
 * It does not follow single events. It compares the chats on disk with what Hindsight was given, and corrects the
 * difference. So it makes no difference how a message disappeared, or whether SillyTavern was running at that time.
 */
export class MemoryService {
    /** @type {Map<string, ChatView>} */
    #views = new Map();
    /** @type {Promise<void>|null} */
    #running = null;
    #again = false;
    #isStopped = false;
    #timer = null;
    #failures = 0;
    /** @type {Promise<any>} */
    #reading = Promise.resolve();
    /** Server and bank that were checked since the start */
    #prepared = '';
    /** @type {ChatRef|null} */
    #openChat = null;
    /**
     * What was learned from each document. This never changes, because a message with another text is another document.
     * @type {WeakMap<import('./store.js').SavedDocument, string[]>}
     */
    #texts = new WeakMap();
    #textsTimer = null;
    /** @type {Promise<any>} */
    #loadingTexts = Promise.resolve();
    /** Old versions are only given up while learning works. Otherwise all of them would be gone if the language model is. */
    #requests = { failures: 0, pausedUntil: 0 };
    /**
     * Brings back what was forgotten, by its id
     * @type {Map<string, () => void>}
     */
    #restorable = new Map();

    /**
     * @param {import('../users.js').UserDirectoryList} directories Folders of the user
     * @param {object} [options]
     * @param {() => string} [options.getApiKey] Gets the key for Hindsight
     * @param {(getModel: () => import('./model-relay.js').MemoryModel|null) => import('./local-server.js').LocalHindsight} [options.createLocalServer] Creates the Hindsight that SillyTavern can run itself
     * @param {(url: string, bank: string, key: string) => HindsightClient} [options.createClient] For tests
     * @param {number} [options.settleTime] For tests
     * @param {number} [options.pollTime] For tests
     * @param {number} [options.learningVersion] For tests
     */
    constructor(directories, { getApiKey = () => '', createLocalServer, createClient, settleTime = SETTLE_TIME, pollTime = POLL_TIME, learningVersion = LEARNING_VERSION } = {}) {
        this.directories = directories;
        this.store = new MemoryStore(directories.memory);
        this.getApiKey = getApiKey;
        this.local = createLocalServer?.(() => this.state.settings.model) ?? null;
        this.createClient = createClient ?? ((url, bank, key) => new HindsightClient(url, bank, key));
        this.settleTime = settleTime;
        this.pollTime = pollTime;
        this.learningVersion = learningVersion;
        /** What is wrong with the connection, empty if nothing is */
        this.problem = '';
        this.version = '';
    }

    get state() {
        return this.store.state;
    }

    get isActive() {
        return this.state.settings.enabled && !!this.#target;
    }

    /** Where the memories are kept, empty if nothing is chosen. Another place does not have what was learned here. */
    get #target() {
        return this.state.settings.local ? 'local' : this.state.settings.url;
    }

    get #isUsingLocal() {
        return this.isActive && this.state.settings.local;
    }

    /** Without a language model there is nothing that could write observations. */
    get #isSummarizing() {
        return this.state.settings.extract && this.state.settings.summarize;
    }

    /** Stops the work in the background. */
    async stop() {
        this.#isStopped = true;
        clearTimeout(this.#timer);
        this.#again = false;
        await this.#running;
        clearTimeout(this.#timer);
    }

    /** Stops everything, before SillyTavern ends. */
    async shutdown() {
        await this.stop();
        await this.local?.stop();
    }

    // Chats on disk

    /**
     * @param {ChatRef} ref Chat
     * @returns {string} Path of its file
     */
    #getChatPath({ avatar, group, file }) {
        const root = group ? this.directories.groupChats : path.join(this.directories.chats, String(avatar).replace('.png', ''));
        const result = path.join(root, `${file}.jsonl`);
        if (!isPathUnderParent(group ? root : this.directories.chats, root) || !isPathUnderParent(root, result)) {
            throw new Error('Invalid chat path');
        }
        return result;
    }

    /**
     * Reads a chat file.
     * @param {ChatRef} ref Chat
     * @returns {{ metadata: object, messages: object[] }} Content. Throws if it can't be read
     */
    #readChat(ref) {
        const data = getChatData(this.#getChatPath(ref));
        // Old group chats have no header.
        const header = data.length && typeof data[0].mes !== 'string' ? data[0] : null;
        return { metadata: header?.chat_metadata ?? {}, messages: header ? data.slice(1) : data };
    }

    /** @returns {{ includeHidden: boolean }} */
    get #unitOptions() {
        return { includeHidden: this.state.settings.includeHidden };
    }

    /**
     * Finds the new place of a chat whose file is gone, because it or its character was renamed.
     * @param {SavedChat} chat Chat
     * @returns {ChatRef|null} New place, null if the chat was deleted
     */
    #findMovedChat(chat) {
        if (!chat.integrity) {
            return null;
        }
        /** @type {ChatRef[]} */
        const candidates = [];
        const addFolder = (folder, owner) => {
            const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
            names.filter(x => x.endsWith('.jsonl')).forEach(x => candidates.push({ ...owner, file: path.parse(x).name }));
        };
        if (chat.group) {
            addFolder(this.directories.groupChats, { group: chat.group });
        } else {
            addFolder(path.join(this.directories.chats, chat.avatar.replace('.png', '')), { avatar: chat.avatar });
            fs.readdirSync(this.directories.chats, { withFileTypes: true })
                .filter(x => x.isDirectory() && fs.existsSync(path.join(this.directories.chats, x.name, `${chat.file}.jsonl`)))
                .forEach(x => candidates.push({ avatar: `${x.name}.png`, file: chat.file }));
        }
        for (const candidate of candidates) {
            if (this.#findChat(candidate)) {
                continue;
            }
            if (readIntegrity(this.#getChatPath(candidate)) === chat.integrity) {
                return candidate;
            }
        }
        return null;
    }

    /**
     * Brings the view of all known chats up to date with the files.
     * @returns {Promise<void>} Rejects if the chats can't be reached
     */
    #readChats() {
        // One after the other, because the background work and a request may both ask for it.
        const result = this.#reading.then(() => this.#readChatsNow());
        this.#reading = result.catch(() => { });
        return result;
    }

    async #readChatsNow() {
        let isChanged = false;
        for (const [id, chat] of Object.entries(this.state.chats)) {
            if (chat.deleted) {
                this.#views.set(id, this.#getDeletedView(chat));
                continue;
            }
            let stat = fs.statSync(this.#getChatPath(chat), { throwIfNoEntry: false });
            if (!stat) {
                // A folder that is not there is a missing disk or a wrong path, not a thousand deleted chats.
                fs.accessSync(chat.group ? this.directories.groupChats : this.directories.chats);
                const place = this.#findMovedChat(chat);
                isChanged = true;
                if (!place) {
                    this.#keepDeletedChat(id) || this.#removeChat(id);
                    delete this.state.lastViews[id];
                    continue;
                }
                this.#moveChat(chat, place);
                stat = fs.statSync(this.#getChatPath(chat));
            }
            const stamp = `${chat.avatar ?? chat.group}/${chat.file}/${stat.mtimeMs}/${stat.size}`;
            if (this.#views.get(id)?.stamp === stamp) {
                continue;
            }
            try {
                const { metadata, messages } = this.#readChat(chat);
                // Without the text, because all chats together would be a lot to keep.
                const units = getChatUnits(messages, this.#unitOptions).map(unit => ({ ...unit, text: undefined, context: undefined, people: undefined, tokens: estimateTokens(unit) }));
                const mode = getChatMode(metadata, chat.defaultMode);
                const learns = mode !== CHAT_MODE.OFF && getChatLearns(metadata, chat.defaultMode);
                if (learns && chat.isPrivate) {
                    // What was written while the chat was private stays private.
                    const isSkipped = new Set(chat.skipped);
                    chat.skipped = units.filter(x => isSkipped.has(x.source) || !this.#isKnown(x)).map(x => x.source);
                }
                if (learns === !!chat.isPrivate) {
                    chat.isPrivate = !learns;
                    isChanged = true;
                }
                this.#views.set(id, { stamp, mode, learns, units, changed: stat.mtimeMs, unreadable: false });
                isChanged = this.#saveLastView(id) || isChanged;
                if (metadata.integrity && metadata.integrity !== chat.integrity) {
                    chat.integrity = metadata.integrity;
                    isChanged = true;
                }
            } catch (error) {
                console.warn('Memory: a chat can not be read.', error.message);
                this.#views.set(id, { stamp, mode: CHAT_MODE.OFF, learns: false, units: [], changed: stat.mtimeMs, unreadable: true });
            }
        }
        if (this.#removeCorrections() || isChanged) {
            this.store.save();
        }
    }

    /**
     * Deletes what the user has decided about exchanges that no chat contains any more. Their text must not stay.
     * @returns {boolean} Whether there was something to delete
     */
    #removeCorrections() {
        const { chats, corrections } = this.state;
        const sources = Object.keys(corrections).filter(x => corrections[x].length);
        const views = Object.keys(chats).map(id => this.#views.get(id));
        if (!sources.length || !views.every(x => x?.unreadable === false)) {
            return false;
        }
        const existing = new Set(views.flatMap(x => x.units.map(unit => unit.source)));
        const outdated = sources.filter(x => !existing.has(x));
        outdated.forEach(x => delete corrections[x]);
        return outdated.length > 0;
    }

    /**
     * Saves what a chat says, if its memories may have to be kept without it. It can be deleted while SillyTavern is not running.
     * @param {string} id Chat
     * @returns {boolean} Whether something was changed
     */
    #saveLastView(id) {
        const { lastViews, settings } = this.state;
        const { mode, units } = this.#views.get(id);
        if (settings.deletedChats !== 'forget' && mode === CHAT_MODE.SHARED && units.length) {
            lastViews[id] = { mode, units };
            return true;
        }
        return id in lastViews && delete lastViews[id];
    }

    /**
     * Keeps what was learned from a chat that was deleted, if the user wants that or has to be asked.
     * @param {string} id Chat
     * @returns {boolean} False if there is nothing to keep
     */
    #keepDeletedChat(id) {
        const { deletedChats } = this.state.settings;
        const current = this.#views.get(id);
        const view = current && !current.unreadable ? current : this.state.lastViews[id];
        const units = view?.units.filter(x => this.#getDocumentIds(x).some(y => this.state.documents[y]?.state === 'ready')) ?? [];
        // What only this chat knew would be of no use to any other.
        if (deletedChats === 'forget' || view?.mode !== CHAT_MODE.SHARED || !units.length) {
            return false;
        }
        const chat = this.state.chats[id];
        this.#removeNotes(id);
        this.#keepSkipped(id);
        chat.deleted = { mode: view.mode, units, isDecided: deletedChats === 'keep' };
        this.#views.set(id, this.#getDeletedView(chat));
        return true;
    }

    /**
     * @param {SavedChat} chat Chat that was deleted, but whose memories are kept
     * @returns {ChatView} What it said at the end. Nothing can be learned from it any more
     */
    #getDeletedView({ deleted: { mode, units } }) {
        return { stamp: '', mode, learns: false, units: /** @type {UnitInfo[]} */ (units), changed: 0, unreadable: false };
    }

    /** @param {string} id Chat that does not exist any more */
    #removeChat(id) {
        this.#keepSkipped(id);
        this.#views.delete(id);
        delete this.state.chats[id];
        this.#removeNotes(id);
    }

    /**
     * What was written while nothing was learned must not be learned if the same chat is imported again.
     * @param {string} id Chat that is deleted
     */
    #keepSkipped(id) {
        const { chats, skipped } = this.state;
        const view = this.#views.get(id);
        const unknown = view && !view.learns ? view.units.filter(x => !this.#isKnown(x)).map(x => x.source) : [];
        if (!unknown.length && !chats[id].skipped?.length) {
            return;
        }
        // Another chat can contain the same messages, and may learn them.
        const others = Object.keys(chats).filter(x => x !== id && this.#views.get(x)?.learns);
        const isLearned = new Set(others.flatMap(x => this.#views.get(x).units.map(unit => unit.source)));
        this.state.skipped = [...new Set([...skipped, ...[...chats[id].skipped ?? [], ...unknown].filter(x => !isLearned.has(x))])];
    }

    /** @param {string} id Chat whose own notes nobody can see any more */
    #removeNotes(id) {
        for (const [noteId, note] of Object.entries(this.state.notes)) {
            if (note.chat === id) {
                delete this.state.notes[noteId];
            }
        }
    }

    /**
     * @param {SavedChat} chat Chat
     * @param {ChatRef} place New place
     */
    #moveChat(chat, place) {
        const oldAvatar = chat.avatar;
        Object.assign(chat, place);
        // The character was renamed if the old one is gone. What the user wrote about it goes with it.
        if (oldAvatar && oldAvatar !== place.avatar && !fs.existsSync(path.join(this.directories.characters, oldAvatar))) {
            [...Object.values(this.state.notes), ...Object.values(this.state.chats).filter(x => x.deleted)]
                .filter(x => x.avatar === oldAvatar).forEach(x => { x.avatar = place.avatar; });
        }
    }

    /**
     * @param {ChatRef} ref Chat
     * @returns {string|null} Id of the chat, null if it is not known yet
     */
    #findChat(ref) {
        return Object.entries(this.state.chats).find(([, chat]) => !chat.deleted && isSameChat(chat, ref))?.[0] ?? null;
    }

    /**
     * Gets the id of a chat, and starts to follow it if it is new. Only what happens from now on is learned, unless the
     * chat has just begun. Old chats are only sent to a language model when the user asks for it.
     * @param {ChatRef} ref Chat
     * @returns {Promise<string|null>} Id, null if the chat is not saved
     */
    async #followChat(ref) {
        const known = this.#findChat(ref);
        if (known || !fs.existsSync(this.#getChatPath(ref))) {
            return known;
        }
        const { metadata, messages } = this.#readChat(ref);
        const units = getChatUnits(messages, this.#unitOptions);
        const parent = metadata.main_chat ? this.#findChat({ ...ref, file: String(metadata.main_chat) }) : null;
        // A chat can be far ahead when it is noticed, because the interface waits for a quiet moment to tell about it.
        // But one that began long ago was imported or restored.
        const isNew = units.length <= 1 || units.every(x => x.time > Math.max(this.state.startedAt, Date.now() - MAX_AGE_OF_NEW_CHAT));
        const id = crypto.randomUUID();
        this.state.chats[id] = {
            ...(ref.group ? { group: ref.group } : { avatar: ref.avatar }),
            file: ref.file,
            integrity: String(metadata.integrity ?? ''),
            parent,
            defaultMode: parent ? this.state.chats[parent].defaultMode : this.state.settings.newChats,
            since: isNew ? 0 : parent ? this.state.chats[parent].since : this.#getEnd(units),
            skipped: parent ? this.state.chats[parent].skipped : undefined,
        };
        this.store.save();
        await this.#readChats();
        return id;
    }

    /**
     * @param {{ time: number }[]} units Units of a chat
     * @returns {number} Time after which a message is new. Taken from the chat, because the clock of the browser may differ
     */
    #getEnd(units) {
        return units.reduce((end, unit) => Math.max(end, unit.time), 0) || Date.now();
    }

    // What should be remembered, and who may know it

    /**
     * @param {UnitInfo} unit Unit
     * @returns {string[]} Ids of the documents for it. One for each fact if the user has decided what it says
     */
    #getDocumentIds({ key, source }) {
        return this.state.corrections[source]?.map(x => getFactId(source, x.text)) ?? [key];
    }

    /**
     * @param {UnitInfo} unit Unit
     * @returns {boolean} Whether it was learned already, so that it stays if nothing new is learned from its chat
     */
    #isKnown({ key, source }) {
        return !!this.state.corrections[source] || ['ready', 'retaining', 'lost'].includes(this.state.documents[key]?.state);
    }

    /** @returns {Map<string, WantedMemory>} All memories that should exist, by document id */
    #getWanted() {
        /** @type {Map<string, WantedMemory>} */
        const wanted = new Map();
        const isAlwaysSkipped = new Set(this.state.skipped);
        for (const [id, { since, skipped, deleted }] of Object.entries(this.state.chats)) {
            const view = this.#views.get(id);
            if (!view) {
                continue;
            }
            const isSkipped = new Set(skipped);
            for (const unit of view.units) {
                const isAllowed = !isSkipped.has(unit.source) && (!isAlwaysSkipped.has(unit.source) || this.#isKnown(unit)) && (view.learns || this.#isKnown(unit)) && (deleted || since === 0 || unit.time > since);
                (isAllowed ? this.#getDocumentIds(unit) : []).forEach((documentId, index) => {
                    const fact = this.state.corrections[unit.source]?.[index];
                    const memory = wanted.get(documentId) ?? { tag: '', persona: unit.persona, holders: [], fact };
                    memory.holders.push({ id, unit });
                    wanted.set(documentId, memory);
                });
            }
        }
        const tags = new Map();
        const getTag = (id, persona) => {
            const key = `${id} ${persona}`;
            tags.has(key) || tags.set(key, getRelationshipTag(this.state.chats[id], persona));
            return tags.get(key);
        };
        for (const memory of wanted.values()) {
            // One scope for each memory, even if several branches contain it. Hindsight has to work through it again for another one.
            const shared = memory.holders.find(x => this.#views.get(x.id).mode === CHAT_MODE.SHARED);
            memory.tag = shared ? getTag(shared.id, memory.persona) : getChatTag(memory.holders[0].id);
        }
        for (const [id, note] of Object.entries(this.state.notes)) {
            wanted.set(getFactId(id, note.text), { tag: this.#getNoteTag(note), persona: note.persona ?? null, holders: [], noteId: id, note });
        }
        return wanted;
    }

    /**
     * @param {MemoryNote} note Note
     * @returns {string} Its scope
     */
    #getNoteTag(note) {
        switch (note.scope) {
            case 'persona': return getPersonaTag(note.persona);
            case 'character': return getCharacterTag(note.group ?? note.avatar);
            case 'relationship': return getRelationshipTag(note, note.persona);
            case 'chat': return getChatTag(note.chat);
            default: return GLOBAL_TAG;
        }
    }

    /**
     * @param {string} a Id of a chat
     * @param {string} b Id of another chat
     * @returns {boolean} Whether one is a branch of the other, or both are of the same chat
     */
    #isSameFamily(a, b) {
        const getRoot = id => {
            const seen = new Set();
            for (let parent; (parent = this.state.chats[id]?.parent) && !seen.has(parent); id = parent) {
                seen.add(parent);
            }
            return id;
        };
        if (getRoot(a) === getRoot(b)) {
            return true;
        }
        const keys = new Set(this.#views.get(a)?.units.map(x => x.key));
        return !!this.#views.get(b)?.units.some(x => keys.has(x.key));
    }

    /**
     * Decides what may be recalled in a chat. This is the only place that does. The scopes in Hindsight only make the search smaller.
     * @param {string} id Id of the chat
     * @param {string} persona Persona that is talking now
     * @returns {Map<string, WantedMemory>} Memories that this chat may know, also those that Hindsight does not have yet
     */
    #getVisible(id, persona) {
        const chat = this.state.chats[id];
        const mode = this.#views.get(id)?.mode ?? CHAT_MODE.OFF;
        if (mode === CHAT_MODE.OFF) {
            return new Map();
        }
        const knowsOthers = mode !== CHAT_MODE.ISOLATED;
        const family = new Map();
        const isFamily = other => {
            if (!family.has(other)) {
                family.set(other, this.#isSameFamily(id, other));
            }
            return family.get(other);
        };
        const isNoteVisible = note => {
            if (note.scope === 'chat') {
                return note.chat === id;
            }
            const isForPersona = !['persona', 'relationship'].includes(note.scope) || note.persona === persona;
            const isForOwner = !['character', 'relationship'].includes(note.scope) || isSameOwner(note, chat);
            return knowsOthers && isForPersona && isForOwner;
        };
        // What happened in the original chat after a branch was made did not happen in the branch.
        const isShared = holder => this.#views.get(holder).mode === CHAT_MODE.SHARED && isSameOwner(this.state.chats[holder], chat)
            && (mode === CHAT_MODE.SHARED || !isFamily(holder));
        const isVisible = ({ note, holders, persona: owner }) => note ? isNoteVisible(note)
            : holders.some(x => x.id === id) || (knowsOthers && owner === persona && holders.some(x => isShared(x.id)));

        return new Map([...this.#getWanted()].filter(([, memory]) => isVisible(memory)));
    }

    // Work in the background

    /** @returns {HindsightClient} Throws if Hindsight is not running yet */
    #getClient() {
        if (!this.state.settings.local) {
            return this.createClient(this.state.settings.url, this.state.bank, this.getApiKey());
        }
        if (!this.local) {
            throw new HindsightError('Hindsight is not installed');
        }
        const connection = this.local.getConnection();
        if (!connection) {
            throw new HindsightError('Hindsight is starting');
        }
        return this.createClient(connection.url, this.state.bank, connection.key);
    }

    /** Compares the chats with Hindsight now, and goes on in the background until both agree. */
    wake() {
        clearTimeout(this.#timer);
        if (!this.isActive || this.#isStopped) {
            return;
        }
        if (this.#running) {
            this.#again = true;
            return;
        }
        this.#running = this.#work().finally(() => {
            this.#running = null;
            // It was woken after the last step, but before this.
            if (this.#again) {
                this.wake();
            }
        });
    }

    /**
     * Changes something while nothing happens in the background.
     * @param {() => Promise<void>} change The change
     */
    async #changeStopped(change) {
        await this.stop();
        try {
            await change();
        } finally {
            this.#isStopped = false;
            this.wake();
        }
    }

    async #work() {
        let delay = null;
        do {
            this.#again = false;
            try {
                delay = await this.#compare();
                this.#failures = 0;
                this.problem = '';
            } catch (error) {
                this.#failures++;
                this.problem = error.message;
                // Whatever changed there in the meantime is found when it is back.
                this.#prepared = '';
                delay = delayAfter(this.#failures);
                console.warn('Memory:', error.message);
            }
        } while (this.#again);
        if (delay !== null) {
            this.#timer = setTimeout(() => this.wake(), delay);
            this.#timer.unref();
        }
    }

    /**
     * Checks the server, and finds out what is different from what SillyTavern remembers about it.
     * @param {HindsightClient} client Client
     */
    async #prepare(client) {
        const target = `${client.url} ${this.state.bank}`;
        if (this.#prepared === target) {
            return;
        }
        this.version = await client.check();
        await client.prepareBank();
        const existing = await client.listDocuments();
        // The server knows more than this file after a backup was restored. What is not wanted there is deleted later.
        const { documents } = this.state;
        for (const [id, tag] of existing) {
            if (!documents[id] || documents[id].state === 'lost') {
                documents[id] = { state: 'ready', tag, version: documents[id]?.version };
            }
        }
        this.#setLost(Object.keys(documents).filter(id => documents[id].state === 'ready' && !existing.has(id)));
        this.store.save();
        this.#prepared = target;
        // Done now, or the first reply would have to wait for it. It does not matter whether something is found.
        await client.recall('hello', [GLOBAL_TAG], { maxTokens: 100, timeout: FIRST_RECALL_TIMEOUT }).catch(error => console.debug('Memory:', error.message));
    }

    /**
     * Marks what was learned, but is not in Hindsight any more. Only the user decides whether it is learned again.
     * @param {string[]} ids Documents
     */
    #setLost(ids) {
        for (const id of ids) {
            const { version, isRequested } = this.state.documents[id];
            this.state.documents[id] = { state: 'lost', tag: '', version, isRequested };
        }
    }

    /** Like `#setLost()` for everything, because the place for the memories is another one now. */
    #setAllLost() {
        const { documents } = this.state;
        Object.keys(documents).filter(id => documents[id].state === 'failed').forEach(id => delete documents[id]);
        // What was requested was meant for the place before.
        Object.values(documents).forEach(x => delete x.isRequested);
        this.#setLost(Object.keys(documents));
        this.state.unconsolidated = 0;
    }

    /**
     * One step of the work.
     * @returns {Promise<number|null>} Milliseconds until the next step, null if there is nothing left to do
     */
    async #compare() {
        if (this.#isUsingLocal && this.local?.isEmpty && Object.values(this.state.documents).some(x => x.state !== 'lost')) {
            // For example after a backup was restored, because it does not contain the database.
            this.state.bank = createBankId();
            this.#setAllLost();
            this.store.save();
        }
        if (this.#isUsingLocal && this.local && !this.local.getConnection()) {
            return this.pollTime;
        }
        const client = this.#getClient();
        await this.#prepare(client);
        const learning = await this.#checkLearning(client);
        await this.#readChats();
        const wanted = this.#getWanted();
        const { documents } = this.state;
        if (this.state.isRestored) {
            // Nobody knows whether the rest was learned before. Only the user decides whether that is paid again.
            [...wanted].filter(([id, { note, fact }]) => !note && !fact && !documents[id]).forEach(([id]) => { documents[id] = { state: 'lost', tag: '' }; });
            delete this.state.isRestored;
            this.store.save();
        }

        let isBusy = learning > 0;
        const delays = [];
        if (!await this.#removeAndMove(client, wanted)) {
            isBusy = true;
        }

        let room = MAX_LEARNING - learning;
        // New messages first. What was requested can be a lot, and take hours.
        const isRequested = ([id]) => !!documents[id]?.isRequested;
        for (const [id, memory] of [...[...wanted].filter(x => !isRequested(x)), ...[...wanted].filter(isRequested)]) {
            const document = documents[id];
            // What the user wrote is kept as it is, without the language model.
            const isWritten = !!memory.note || !!memory.fact;
            const isOpen = !document || document.state === 'failed' || (document.state === 'lost' && isWritten) || (document.isRequested && document.state !== 'retaining');
            if (!isOpen || (!this.state.settings.learn && !isWritten && !document?.isRequested)) {
                continue;
            }
            const readyAt = Math.max(this.#getSettledAt(memory), document?.retryAt ?? 0, document?.isRequested ? this.#requests.pausedUntil : 0);
            if (readyAt > Date.now()) {
                delays.push(readyAt - Date.now());
            } else {
                isBusy = true;
                if (room > 0) {
                    room--;
                    await this.#learn(client, id, memory);
                }
            }
        }

        if (isBusy) {
            delays.push(this.pollTime);
        } else if (this.#isSummarizing && this.state.unconsolidated > 0) {
            const restsAt = this.#getRestTime();
            if (this.state.unconsolidated >= CONSOLIDATE_AFTER || restsAt <= Date.now()) {
                await client.consolidate();
                this.state.unconsolidated = 0;
                this.store.save();
            } else {
                delays.push(restsAt - Date.now());
            }
        }
        return delays.length ? Math.max(Math.min(...delays), 50) : null;
    }

    /**
     * Deletes what no chat contains any more, and moves what belongs to another scope now.
     * @param {HindsightClient} client Client
     * @param {Map<string, WantedMemory>} wanted Memories that should exist
     * @returns {Promise<boolean>} False if it has to wait
     */
    async #removeAndMove(client, wanted) {
        const { documents, chats } = this.state;
        // A chat that can't be read may still contain what no other one does. That is not recalled, but also not deleted.
        if (!Object.keys(chats).every(id => this.#views.get(id)?.unreadable === false)) {
            return true;
        }
        // What is being learned has to wait until that is over, or it would come back.
        const settled = Object.entries(documents).filter(([, x]) => x.state !== 'retaining');
        const outdated = settled.filter(([id]) => !wanted.has(id));
        const misplaced = settled.filter(([id, x]) => x.state === 'ready' && wanted.has(id) && wanted.get(id).tag !== x.tag);
        if (!outdated.length && !misplaced.length) {
            return true;
        }
        // An observation that is being written right now would keep what is deleted. Only this class starts that, see prepareBank().
        if (await client.isConsolidating()) {
            return false;
        }
        for (const [id] of outdated) {
            await client.deleteDocument(id);
            delete documents[id];
            this.state.unconsolidated++;
            this.store.save();
        }
        for (const [id, document] of misplaced) {
            await client.setTag(id, wanted.get(id).tag);
            document.tag = wanted.get(id).tag;
            this.state.unconsolidated++;
            this.store.save();
        }
        return true;
    }

    /**
     * Looks what became of the documents that Hindsight is learning.
     * @param {HindsightClient} client Client
     * @returns {Promise<number>} Number of documents that are still being learned
     */
    async #checkLearning(client) {
        let count = 0;
        for (const [id, document] of Object.entries(this.state.documents)) {
            if (document.state !== 'retaining') {
                continue;
            }
            const { status, error } = await client.getOperation(document.operation);
            // Hindsight forgets finished operations after some time. That must not make it learn the same again.
            if (status === 'completed' || (status === 'not_found' && await client.hasDocument(id))) {
                this.state.documents[id] = { state: 'ready', tag: document.tag, version: this.learningVersion };
                this.state.unconsolidated++;
                Object.assign(this.#requests, { failures: 0, pausedUntil: 0 });
            } else if (status === 'not_found') {
                // The request never arrived, so it can be sent again at once.
                this.#setFailed(id, '');
            } else if (status === 'failed' || status === 'cancelled') {
                this.#setFailed(id, error || status);
            } else {
                count++;
                document.error = error;
                continue;
            }
            this.store.save();
        }
        return count;
    }

    /**
     * @param {string} id Document id
     * @param {string} error What went wrong, empty if it only has to be sent again
     */
    #setFailed(id, error) {
        const { tag, tries = 0, isRequested } = this.state.documents[id];
        const count = error ? tries + 1 : tries;
        this.state.documents[id] = { state: 'failed', tag, error, tries: count, retryAt: error ? Date.now() + delayAfter(count) : 0, isRequested };
        if (error) {
            this.#requests.pausedUntil = Date.now() + delayAfter(++this.#requests.failures);
        }
    }

    /**
     * @param {WantedMemory} memory Memory
     * @returns {number} When it may be learned
     */
    #getSettledAt({ holders, fact }) {
        if (fact) {
            return 0;
        }
        const times = holders.map(({ id, unit }) => {
            const view = this.#views.get(id);
            const isLast = view.units[view.units.length - 1].key === unit.key;
            return isLast && this.#openChat && isSameChat(this.state.chats[id], this.#openChat) ? this.#getRestTime() : 0;
        });
        return times.length ? Math.min(...times) : 0;
    }

    /** @returns {number} When the open chat has rested long enough */
    #getRestTime() {
        const view = this.#openChat && this.#views.get(this.#findChat(this.#openChat) ?? '');
        return view ? view.changed + this.settleTime : 0;
    }

    /**
     * @param {string} id Id of the chat
     * @param {{ source: string, time: number }} unit Exchange of this chat
     * @returns {boolean} False if it was private, or the chat is only learned from a later point
     */
    #mayLearn(id, { source, time }) {
        const { since, skipped = [] } = this.state.chats[id];
        return !skipped.includes(source) && !this.state.skipped.includes(source) && (since === 0 || time > since);
    }

    /**
     * @param {HindsightClient} client Client
     * @param {string} id Document id
     * @param {WantedMemory} memory Memory
     */
    async #learn(client, id, { tag, holders, fact, note }) {
        const holder = holders.find(x => this.#views.get(x.id).learns);
        const written = note ?? (fact && { text: fact.text, date: holders[0].unit.date });
        // What may not be learned is not sent as context either. After a correction, the messages say something that is not true any more.
        const isAllowed = unit => this.#mayLearn(holder.id, unit) && !this.state.corrections[unit.source];
        const source = written ?? (holder && getChatUnits(this.#readChat(this.state.chats[holder.id]).messages, { ...this.#unitOptions, isAllowed }).find(x => x.key === id));
        const old = this.state.documents[id];
        if (!source) {
            // The chat has just changed. The next step sees that.
            delete old?.isRequested;
            return;
        }
        if (old?.isRequested && old.state === 'ready') {
            // Hindsight would skip a text that it has already. See #removeAndMove() for why it has to wait.
            if (await client.isConsolidating()) {
                return;
            }
            await client.deleteDocument(id);
        }
        const operation = crypto.randomUUID();
        // Saved first. Otherwise nobody knows about the document if SillyTavern is closed now.
        this.state.documents[id] = { state: 'retaining', tag, operation, tries: old?.tries ?? 0, isRequested: old?.isRequested };
        this.store.save();
        try {
            await client.retain({ id, text: source.text, context: source.context, people: source.people, date: source.date, tag, isVerbatim: !!written || !this.state.settings.extract }, operation);
        } catch (error) {
            const isRefused = error instanceof HindsightError && [400, 413, 422].includes(error.status);
            if (!isRefused) {
                throw error;
            }
            this.#setFailed(id, error.message);
            this.store.save();
        }
    }

    /**
     * Finds what the user can decide to learn again.
     * @param {Map<string, WantedMemory>} wanted All memories that should exist
     * @returns {{ lost: string[], outdated: string[] }} Documents that Hindsight does not have any more, and those of an older version of SillyTavern
     */
    #getRelearnable(wanted) {
        const { documents } = this.state;
        // The messages of a deleted chat are gone, and nothing is sent from a private one.
        const ids = [...wanted].filter(([, { note, fact, holders }]) => !note && !fact && holders.some(x => this.#views.get(x.id).learns)).map(([id]) => id);
        return {
            // Another server may still have it. That is not known before it was asked.
            lost: this.#prepared ? ids.filter(x => documents[x]?.state === 'lost' && !documents[x].isRequested) : [],
            outdated: ids.filter(x => documents[x]?.state === 'ready' && !documents[x].isRequested && (documents[x].version ?? 1) < this.learningVersion),
        };
    }

    /**
     * Learns again what is lost or was learned by an older version.
     * @returns {Promise<number>} Number of exchanges
     */
    async relearn() {
        await this.#readChats();
        const { lost, outdated } = this.#getRelearnable(this.#getWanted());
        this.#request([...lost, ...outdated]);
        this.store.save();
        this.wake();
        return lost.length + outdated.length;
    }

    /** @param {string[]} ids Documents that the user wants to learn, maybe again */
    #request(ids) {
        const { documents } = this.state;
        this.state.requested = ids.length + (this.#countRequested() ? this.state.requested ?? 0 : 0);
        ids.forEach(id => { documents[id] = { ...documents[id] ?? { state: 'lost', tag: '' }, isRequested: true }; });
        Object.assign(this.#requests, { failures: 0, pausedUntil: 0 });
    }

    /** @returns {number} How many of the requested documents are not learned yet */
    #countRequested() {
        return Object.values(this.state.documents).filter(x => x.isRequested).length;
    }

    /**
     * Cancels what the user has requested. What is sent already is still learned. The rest is missing, or stays as it was.
     * @returns {number} Number of exchanges that are not learned
     */
    cancelRequested() {
        let count = 0;
        for (const [id, document] of Object.entries(this.state.documents).filter(([, x]) => x.isRequested)) {
            count += Number(document.state !== 'retaining');
            delete document.isRequested;
            if (document.state === 'failed') {
                this.#setLost([id]);
            }
        }
        this.state.requested = 0;
        Object.assign(this.#requests, { failures: 0, pausedUntil: 0 });
        this.store.save();
        this.wake();
        return count;
    }

    /**
     * @param {UnitInfo[]} units Exchanges
     * @returns {number} About how many tokens it needs to learn them, 0 if no language model is used
     */
    #estimate(units) {
        const tokens = units.reduce((sum, x) => sum + (x.tokens ?? 0), 0);
        return !this.state.settings.extract ? 0 : this.#isSummarizing ? tokens * SUMMARY_FACTOR : tokens;
    }

    /**
     * @param {string} id Id of a chat
     * @returns {UnitInfo[]} Exchanges of it that are learned if the user wants to learn the whole chat
     */
    #getUnlearned(id) {
        const { corrections, documents } = this.state;
        const isMissing = document => !document || (document.state === 'lost' && !document.isRequested);
        return this.#views.get(id).units.filter(x => !corrections[x.source]?.length && isMissing(documents[x.key]));
    }

    // What the interface asks for

    /**
     * Tells which chat is open now, and starts to follow it.
     * @param {ChatRef|null} ref Chat, null if none is open
     */
    async open(ref) {
        if (!this.isActive) {
            return;
        }
        // First, because the work in the background may be running already.
        this.#openChat = ref;
        await this.#readChats();
        if (ref) {
            await this.#followChat(ref);
        }
        this.wake();
    }

    /**
     * Finds memories for the next reply.
     * @param {object} request
     * @param {ChatRef} request.chat Chat
     * @param {string} request.persona Persona that is talking
     * @param {string} request.query Text to find memories for
     * @param {string} [request.conversation] The last messages, with the query in them. Tells what a short query is about
     * @param {number} request.contextStart Index of the first message that is in the prompt anyway
     * @param {number} request.maxTokens Space in the prompt for what is found
     * @param {boolean} [request.withPinned] Whether to add everything that the user has pinned
     * @returns {Promise<{ memories: object[], withheld: number, problem?: string }>} The most relevant memories from the oldest to the newest,
     * the number of results that this chat may not know, and what went wrong if there are only the pinned ones
     */
    async recall({ chat: ref, persona, query, conversation = '', contextStart, maxTokens, withPinned = false }) {
        if (!this.isActive) {
            return { memories: [], withheld: 0 };
        }
        await this.#readChats();
        const id = await this.#followChat(ref);
        if (!id) {
            return { memories: [], withheld: 0 };
        }
        // SillyTavern has these itself, so they are there even if Hindsight is not.
        const getPinned = () => withPinned ? [...this.#getVisible(id, persona).values()].filter(x => (x.note ?? x.fact)?.isPinned).map(memory => ({
            id: this.#getPublicId(memory),
            text: (memory.note ?? memory.fact).text,
            isSummary: false,
            isPinned: true,
            date: memory.note?.date ?? memory.holders[0].unit.date,
            sources: [this.#describeSource(memory, id)],
        })) : [];
        // Things change. In this order, the last word on something comes last.
        const getTime = ({ date }) => Date.parse(date) || 0;
        const sort = memories => memories.sort((a, b) => getTime(a) - getTime(b));
        try {
            const { memories, withheld } = await this.#search({ id, persona, query, conversation, contextStart, maxTokens, withPinned });
            return { memories: sort([...getPinned(), ...memories]), withheld };
        } catch (error) {
            const pinned = getPinned();
            if (!pinned.length) {
                throw error;
            }
            return { memories: sort(pinned), withheld: 0, problem: error.message };
        }
    }

    /**
     * Finds memories with Hindsight.
     * @param {object} request Like for `recall()`, with the id of the chat. What is pinned is left out if it is added anyway
     * @returns {Promise<{ memories: object[], withheld: number }>} The most relevant memories
     */
    async #search({ id, persona, query, conversation, contextStart, maxTokens, withPinned }) {
        const nothing = { memories: [], withheld: 0 };
        const getReady = () => new Map([...this.#getVisible(id, persona)].filter(([key]) => this.state.documents[key]?.state === 'ready'));
        const tags = new Set([...getReady().keys()].map(x => this.state.documents[x].tag).filter(Boolean));
        if (!query.trim() || !tags.size) {
            return nothing;
        }
        // In one search, the last reply would drown what the user says now. Alone, "yes, that one" finds nothing.
        const client = this.#getClient();
        const queries = [query, conversation].filter((x, i, all) => x.trim() && all.indexOf(x) === i);
        const answers = await Promise.all(queries.map(x => client.recall(x, [...tags], { maxTokens: maxTokens * RECALL_RESERVE, timeout: RECALL_TIMEOUT })));
        const results = mergeResults(answers.map(x => sortByMeaning(x.results)));
        const sourceFacts = Object.assign({}, ...answers.map(x => x.sourceFacts));

        // The search took a while. What counts is what the chats say now.
        await this.#readChats();
        if (!this.state.chats[id]) {
            return nothing;
        }
        const visible = getReady();
        const isPinned = x => !!(visible.get(x).note ?? visible.get(x).fact)?.isPinned;
        const inPrompt = new Set([
            ...this.#views.get(id).units.filter(x => x.lastIndex >= contextStart).flatMap(x => this.#getDocumentIds(x)),
            ...(withPinned ? [...visible.keys()].filter(isPinned) : []),
        ]);
        const found = [];
        let withheld = 0;
        for (const fact of results) {
            const isSummary = fact.type === 'observation';
            if (isSummary && !this.#isSummarizing) {
                continue;
            }
            const factIds = isSummary ? fact.source_fact_ids ?? [] : [fact.id];
            const documentIds = isSummary ? factIds.map(x => sourceFacts[x]?.document_id) : [fact.document_id];
            // An observation may contain something from each of its sources. If this chat may not know one of them, or it is gone, the text is not safe.
            if (!documentIds.length || !documentIds.every(x => visible.has(x))) {
                withheld++;
            } else if (documentIds.some(x => !inPrompt.has(x))) {
                const { note, fact: written } = visible.get(documentIds[0]);
                const text = note || written ? fact.text : getFactText(fact.text);
                found.push({ fact, text, isSummary, factIds, documentIds: [...new Set(documentIds)] });
            }
        }
        const covered = new Set(found.filter(x => x.isSummary).flatMap(x => x.factIds));
        let space = maxTokens * CHARACTERS_PER_TOKEN;
        const memories = found.filter(x => x.isSummary || !covered.has(x.fact.id)).filter(({ text }) => {
            const fits = text.length <= space;
            space -= fits ? text.length : 0;
            return fits;
        });
        return {
            withheld,
            memories: memories.map(({ fact, text, isSummary, documentIds }) => ({
                id: isSummary ? '' : this.#getPublicId(visible.get(documentIds[0]), text),
                text,
                isSummary,
                isPinned: !isSummary && isPinned(documentIds[0]),
                // It matters when it was said, not when it happened.
                date: fact.mentioned_at ?? fact.occurred_start ?? null,
                sources: documentIds.map(x => this.#describeSource(visible.get(x), id)),
            })),
        };
    }

    /**
     * @param {WantedMemory} memory Memory
     * @param {string} [text] What was learned, if the user has not decided about it
     * @returns {string} Id for the interface, with which it can be changed
     */
    #getPublicId({ holders, fact, noteId }, text) {
        return noteId ?? getFactId(holders[0].unit.source, fact?.text ?? text);
    }

    /**
     * @param {WantedMemory} memory Memory
     * @param {string|null} chatId Chat that is open
     * @returns {object} Where it comes from, for the interface
     */
    #describeSource({ holders, note, noteId, persona }, chatId) {
        const { id, unit } = holders.find(x => x.id === chatId) ?? holders[0] ?? { id: note.chat };
        const { avatar, group, file, deleted } = this.state.chats[id] ?? note;
        return {
            id: noteId ?? unit.source,
            avatar, group, file, persona,
            isDeleted: !!deleted,
            isOpenChat: !!id && id === chatId,
            ...(note ? { note: note.scope, date: note.date } : { first: unit.firstIndex, last: unit.lastIndex, date: unit.date }),
        };
    }

    /**
     * Gets what was learned from documents.
     * @param {string[]} ids Documents that are ready
     */
    async #loadTexts(ids) {
        const { documents } = this.state;
        clearTimeout(this.#textsTimer);
        this.#textsTimer = setTimeout(() => { this.#texts = new WeakMap(); }, KEEP_TEXTS);
        this.#textsTimer.unref();

        // As they are now. If one is learned again in the meantime, it is another object.
        const missing = new Map(ids.filter(x => !this.#texts.has(documents[x])).map(x => [x, { document: documents[x], texts: new Set() }]));
        if (!missing.size) {
            return;
        }
        const client = this.#getClient();
        const add = facts => facts.forEach(x => missing.get(x.document_id)?.texts.add(getFactText(x.text)));
        if (missing.size <= MAX_SINGLE_DOCUMENTS) {
            const open = [...missing.keys()];
            await Promise.all(Array.from({ length: DOCUMENT_REQUESTS }, async () => {
                for (let documentId; (documentId = open.shift());) {
                    add(await client.listFacts({ documentId }));
                }
            }));
        } else {
            const tags = [...new Set([...missing.values()].map(x => x.document.tag))];
            add(await client.listFacts({ tags: tags.length > MAX_LISTED_SCOPES || tags.includes('') ? [] : tags }));
        }
        missing.forEach(({ document, texts }) => this.#texts.set(document, [...texts]));
    }

    /**
     * Lists what is remembered.
     * @param {object} request
     * @param {ChatRef|null} request.chat Chat that is open
     * @param {string} request.persona Persona that is talking
     * @param {'chat'|'known'|'all'} request.from What comes from this chat, what it may know, or everything
     * @param {number} [request.limit] How many entries to return
     * @param {boolean} [request.isQuick] Whether to answer before everything is counted, if that takes long
     * @param {string} [request.search] Only what contains all of these words
     * @param {string} [request.owner] Only what belongs to this character or group, see `getOwnerKey()`
     * @param {boolean} [request.onlyPinned] Only what the user has pinned
     * @param {Record<string, string>} [request.names] Names of characters, groups and personas, as the user sees them. Searched too
     * @param {string} [request.locale] Language in which the user sees dates. Searched too
     * @returns {Promise<MemoryList>} Exchanges and notes, the newest first
     */
    async list({ chat: ref, persona, from, limit = Infinity, isQuick = false, search = '', owner = '', onlyPinned = false, names = {}, locale }) {
        const collect = async () => {
            await this.#readChats();
            const id = ref ? this.#findChat(ref) : null;
            /** @type {Map<string, WantedMemory>} */
            let wanted = new Map();
            if (from === 'all') {
                wanted = this.#getWanted();
            } else if (id && from === 'known') {
                wanted = this.#getVisible(id, persona);
            } else if (id) {
                wanted = new Map([...this.#getWanted()].filter(([, { note, holders }]) => note ? note.chat === id : holders.some(x => x.id === id)));
            }

            /** @type {Map<string, { source: any, time: number, memories: { documentId: string, memory: WantedMemory }[] }>} */
            const groups = new Map();
            for (const [documentId, memory] of wanted) {
                const source = this.#describeSource(memory, id);
                const group = groups.get(source.id) ?? { source, time: memory.note ? Date.parse(memory.note.date) || 0 : memory.holders[0].unit.time, memories: [] };
                group.memories.push({ documentId, memory });
                groups.set(source.id, group);
            }
            return {
                wanted,
                sources: [...groups.values()].map(x => x.source),
                sorted: [...groups.values()].filter(x => !owner || getOwnerKey(x.source) === owner)
                    .sort((a, b) => b.time - a.time || (b.source.first ?? 0) - (a.source.first ?? 0)),
            };
        };
        let { wanted, sources, sorted } = await collect();

        // Hindsight only has to be asked for what the user did not decide about, and nothing of that is pinned.
        const { documents } = this.state;
        const isLearned = ({ documentId, memory: { note, fact } }) => !note && !fact && documents[documentId]?.state === 'ready';
        const getLearnedIds = list => list.flatMap(x => x.memories).filter(isLearned).map(x => x.documentId);
        const words = search.toLowerCase().split(/\s+/).filter(Boolean);
        const isFiltering = onlyPinned || words.length > 0;
        const matches = this.#createMatcher(words, names, locale);

        const createEntry = ({ source, memories }) => {
            const [{ documentId, memory }] = memories;
            const isWritten = !!memory.note || !!memory.fact;
            const facts = memories.flatMap(({ documentId, memory }) => {
                const written = memory.note ?? memory.fact;
                const texts = written ? [written.text] : documents[documentId]?.state === 'ready' ? this.#texts.get(documents[documentId]) ?? [] : [];
                return texts.filter(text => (!onlyPinned || written?.isPinned) && matches(text, source))
                    .map(text => ({ memory, text, isPinned: !!written?.isPinned, isEdited: !!memory.fact?.isEdited }));
            });
            return {
                source,
                // What the user wrote does not have to be learned to be shown.
                state: isWritten ? 'ready' : documents[documentId]?.state ?? (this.#getSettledAt(memory) > Date.now() ? 'resting' : 'waiting'),
                error: documents[documentId]?.error ?? '',
                facts,
            };
        };
        // Only for what is returned, because there can be very many.
        const addIds = ({ facts, ...entry }) => ({ ...entry, facts: facts.map(({ memory, ...fact }) => ({ id: this.#getPublicId(memory, fact.text), ...fact })) });
        // Those where nothing was worth remembering are only of interest for someone who gets everything.
        const isShown = entry => entry.facts.length > 0 || (!isFiltering && (limit === Infinity || !['ready', 'lost'].includes(entry.state)));

        let problem = '';
        let isComplete = true;
        let entries = [];
        try {
            const open = this.isActive && !onlyPinned ? getLearnedIds(sorted).filter(x => !this.#texts.has(documents[x])) : [];
            if (isQuick && !isFiltering && open.length > MAX_SINGLE_DOCUMENTS) {
                isComplete = false;
                let end = 0;
                for (let count = 0; end < sorted.length && count < limit; end += MAX_SINGLE_DOCUMENTS) {
                    const part = sorted.slice(end, end + MAX_SINGLE_DOCUMENTS);
                    await this.#loadTexts(getLearnedIds(part));
                    count += part.map(createEntry).filter(isShown).length;
                }
                ({ wanted, sources, sorted } = await collect());
                entries = sorted.slice(0, end).map(createEntry).filter(isShown);
            } else if (open.length) {
                // One after the other, because the next one may need the same.
                const loading = this.#loadingTexts.then(() => this.#loadTexts(getLearnedIds(sorted)));
                this.#loadingTexts = loading.catch(() => { });
                await loading;
                // That took a while. What counts is what the chats say now.
                ({ wanted, sources, sorted } = await collect());
            }
        } catch (error) {
            problem = error.message;
            isComplete = true;
        }
        if (isComplete) {
            entries = sorted.filter(x => !problem || !x.memories.some(isLearned)).map(createEntry);
        }
        const shown = isComplete ? entries.filter(isShown) : entries;
        const getKeys = getKey => [...new Set(sources.map(getKey))].filter(Boolean);
        return {
            problem,
            entries: shown.slice(0, limit).map(addIds),
            isComplete,
            hasMore: shown.length > limit || !isComplete,
            count: shown.reduce((sum, x) => sum + x.facts.length, 0),
            empty: entries.filter(x => x.state === 'ready' && !x.facts.length).length,
            pinned: [...wanted.values()].map(x => x.note ?? x.fact).filter(x => x?.isPinned).map(x => x.text),
            owners: getKeys(getOwnerKey),
            personas: getKeys(x => x.persona),
        };
    }

    /**
     * @param {string[]} words What the user is looking for, in lower case
     * @param {Record<string, string>} names Names that the user sees, by `getOwnerKey()` or `persona:` and the persona
     * @param {string} [locale] Language of the dates
     * @returns {(text: string, source: any) => boolean} Whether a memory contains all words, in its text or in what is shown about its source
     */
    #createMatcher(words, names, locale) {
        if (!words.length) {
            return () => true;
        }
        const format = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' });
        const descriptions = new Map();
        const describe = source => {
            if (!descriptions.has(source)) {
                const time = Date.parse(source.date);
                const parts = [names[getOwnerKey(source)], names[`persona:${source.persona}`], source.file, time ? format.format(time) : ''];
                descriptions.set(source, parts.filter(Boolean).join(' ').toLowerCase());
            }
            return descriptions.get(source);
        };
        return (text, source) => {
            const lower = text.toLowerCase();
            return words.every(x => lower.includes(x) || describe(source).includes(x));
        };
    }

    /**
     * @param {ChatRef|null} ref Chat that is open
     * @returns {Promise<object>} State of the memory, for the interface
     */
    async getStatus(ref) {
        const { settings, documents } = this.state;
        let problem = this.problem;
        try {
            await this.#readChats();
        } catch (error) {
            problem = error.message;
        }
        const wanted = this.#getWanted();
        const isReady = key => documents[key]?.state === 'ready';
        const id = ref ? this.#findChat(ref) : null;
        const view = id ? this.#views.get(id) : null;
        const learned = view?.units.map(x => this.#getDocumentIds(x)).filter(ids => ids.some(x => wanted.has(x))) ?? [];
        const { lost, outdated } = this.#getRelearnable(wanted);
        const requested = this.#countRequested();
        const unlearned = view?.learns ? this.#getUnlearned(id) : [];
        return {
            // Without the connection of the model. It can contain headers that nobody else should see.
            settings: { ...settings, model: settings.model && { profile: settings.model.profile, name: settings.model.name } },
            isStarting: this.#isUsingLocal && !!this.local?.isStarting,
            modelProblem: this.#isUsingLocal && this.local?.modelProblem || '',
            problem,
            version: this.version,
            unreadable: [...this.#views.values()].filter(x => x.unreadable).length,
            ready: [...wanted.keys()].filter(isReady).length,
            waiting: [...wanted].filter(([x, { note, fact }]) => documents[x]?.isRequested || (!isReady(x) && (note || fact || documents[x]?.state !== 'lost'))).length,
            otherServers: Object.keys(this.state.banks).filter(x => x !== 'local'),
            lost: lost.length,
            outdated: outdated.length,
            relearnTokens: this.#estimate([...lost, ...outdated].map(x => wanted.get(x).holders[0].unit)),
            requested: requested ? { done: Math.max((this.state.requested ?? 0) - requested, 0), total: Math.max(this.state.requested ?? 0, requested) } : null,
            deleting: Object.keys(documents).filter(x => !wanted.has(x)).length,
            error: Object.values(documents).find(x => x.error)?.error ?? '',
            undecided: Object.entries(this.state.chats).filter(([, x]) => x.deleted?.isDecided === false)
                .map(([chatId, x]) => ({ id: chatId, avatar: x.avatar, group: x.group, file: x.file, count: x.deleted.units.length })),
            chat: view && { mode: view.mode, learns: view.learns, total: view.units.length, wanted: learned.length, ready: learned.filter(ids => ids.every(isReady)).length, unlearned: unlearned.length, unlearnedTokens: this.#estimate(unlearned) },
        };
    }

    /**
     * @param {string} url Address of a server
     * @returns {Promise<string>} Its version. Throws if it can't be used
     */
    testConnection(url) {
        return this.createClient(url, this.state.bank, this.getApiKey()).check();
    }

    /**
     * Changes the settings.
     * @param {Partial<import('./store.js').MemoryState['settings']>} settings New values
     * @param {object} [options]
     * @param {boolean} [options.canSwitch] Whether it is fine to use another server, which does not have what was learned
     * @returns {Promise<boolean>} False if the server is another one and the user has to decide first
     */
    async updateSettings(settings, { canSwitch = false } = {}) {
        const { local, url } = { ...this.state.settings, ...settings };
        const target = local ? 'local' : url;
        const isOtherServer = target !== this.#target;
        if (isOtherServer && Object.keys(this.state.documents).length && !canSwitch) {
            return false;
        }
        await this.#changeStopped(async () => {
            if (isOtherServer) {
                // If the user comes back, the old memories are still there.
                const { banks, bank } = this.state;
                if (this.#target) {
                    banks[this.#target] = bank;
                }
                this.state.bank = banks[target] ?? createBankId();
                delete banks[target];
                this.#setAllLost();
            }
            if (settings.enabled && !this.state.settings.enabled) {
                this.state.startedAt = Date.now();
            }
            Object.assign(this.state.settings, settings);
            if (!this.#isUsingLocal) {
                await this.local?.stop();
            }
            this.problem = '';
            this.#failures = 0;
            this.#prepared = '';
            // Every chat is read again, but what it said until now is still needed if it gets deleted before that.
            this.#views.forEach(view => { view.stamp = ''; });
            this.store.save();
        });
        return true;
    }

    /**
     * Changes the language model of the Hindsight that SillyTavern runs. What was learned stays.
     * @param {import('./model-relay.js').MemoryModel|null} model Choice of the user
     */
    setModel(model) {
        if (JSON.stringify(model) === JSON.stringify(this.state.settings.model)) {
            return;
        }
        this.state.settings.model = model;
        // The old one may have been the reason.
        Object.values(this.state.documents).filter(x => x.state === 'failed').forEach(x => { x.retryAt = 0; });
        this.#requests.pausedUntil = 0;
        this.store.save();
        this.wake();
    }

    /**
     * Learns a chat from its beginning, or forgets all of it. What comes next is learned in both cases.
     * @param {ChatRef} ref Chat
     * @param {boolean} learn Whether to learn or to forget
     */
    async setChatLearned(ref, learn) {
        await this.#readChats();
        const id = await this.#followChat(ref);
        if (!id) {
            return;
        }
        const { units, learns } = this.#views.get(id);
        const unlearned = learn && learns ? this.#getUnlearned(id) : [];
        this.state.chats[id].since = learn ? 0 : this.#getEnd(units);
        delete this.state.chats[id].skipped;
        if (learn) {
            units.filter(x => !this.state.corrections[x.source]?.length).forEach(x => delete this.state.corrections[x.source]);
            this.#request(unlearned.map(x => x.key));
            const sources = new Set(units.map(x => x.source));
            this.state.skipped = this.state.skipped.filter(x => !sources.has(x));
        }
        this.store.save();
        this.wake();
    }

    /**
     * Answers what happens to the memories of chats that were deleted.
     * @param {string[]} ids Chats
     * @param {boolean} keep Whether to keep their memories
     */
    async decideDeleted(ids, keep) {
        for (const id of ids.filter(x => this.state.chats[x]?.deleted)) {
            if (keep) {
                this.state.chats[id].deleted.isDecided = true;
            } else {
                this.#removeChat(id);
            }
        }
        this.store.save();
        this.wake();
    }

    /**
     * Finds a memory by the id that the interface has.
     * @param {string} id Id of a note, of an exchange, or of one thing that an exchange says
     * @returns {Promise<FoundMemory|null>} Null if there is none
     */
    async #find(id) {
        await this.#readChats();
        const source = this.state.notes[id] ? id : id.split('-')[0];
        for (const [documentId, { noteId, holders }] of this.#getWanted()) {
            if ((noteId ?? holders[0].unit.source) === source) {
                return noteId ? { noteId } : { unit: holders[0].unit, chat: holders[0].id, documentId };
            }
        }
        return null;
    }

    /**
     * Replaces one thing that an exchange says. From now on, the user decides what this exchange says, and not the language model.
     * @param {FoundMemory} exchange Exchange
     * @param {string} id Id of the fact
     * @param {(fact: MemoryFact, index: number) => MemoryFact|null} change Returns the new version, null if nothing is left of it
     * @returns {Promise<boolean>} False if the exchange does not say that
     */
    async #changeFact({ unit: { source }, documentId }, id, change) {
        const { corrections } = this.state;
        const learned = corrections[source] ? [] : (await this.#getClient().listFacts({ documentId })).map(x => ({ text: getFactText(x.text) }));
        // Something else may have been changed while Hindsight was asked.
        const facts = corrections[source] ?? learned.filter((x, i) => learned.findIndex(y => y.text === x.text) === i);
        const index = facts.findIndex(x => getFactId(source, x.text) === id);
        if (index < 0) {
            return false;
        }
        const changed = change(facts[index], index);
        corrections[source] = facts.toSpliced(index, 1, ...(changed ? [changed] : [])).filter(x => x === changed || x.text !== changed?.text);
        return true;
    }

    /**
     * @param {string} id Id of what was forgotten
     * @param {() => void} restore Brings it back
     */
    #setRestorable(id, restore) {
        this.#restorable.delete(id);
        this.#restorable.set(id, restore);
        if (this.#restorable.size > MAX_RESTORABLE) {
            this.#restorable.delete(this.#restorable.keys().next().value);
        }
    }

    /**
     * Forgets a note, an exchange, or one thing that an exchange says. It is not learned again.
     * @param {string} id Id
     * @returns {Promise<boolean>} False if nothing with this id is remembered
     */
    async forget(id) {
        const found = await this.#find(id);
        if (!found) {
            return false;
        }
        const { notes, corrections } = this.state;
        const source = found.unit?.source;
        if (found.noteId) {
            const note = notes[id];
            delete notes[id];
            this.#setRestorable(id, () => { notes[id] = note; });
        } else if (id === source) {
            const before = corrections[source];
            corrections[source] = [];
            this.#setRestorable(id, () => {
                delete corrections[source];
                Object.assign(corrections, before && { [source]: before });
            });
        } else {
            const isFound = await this.#changeFact(found, id, (fact, index) => {
                this.#setRestorable(id, () => { corrections[source] = (corrections[source] ?? []).toSpliced(index, 0, fact); });
                return null;
            });
            if (!isFound) {
                return false;
            }
        }
        this.store.save();
        this.wake();
        return true;
    }

    /**
     * Brings back what was just forgotten.
     * @param {string} id Id that it had
     * @returns {boolean} False if that is not possible any more
     */
    restore(id) {
        const restore = this.#restorable.get(id);
        if (!restore) {
            return false;
        }
        this.#restorable.delete(id);
        restore();
        this.store.save();
        this.wake();
        return true;
    }

    /**
     * Changes a note or one thing that an exchange says.
     * @param {string} id Id
     * @param {object} changes What to change
     * @param {string} [changes.text] New text
     * @param {boolean} [changes.isPinned] Whether it is always in the prompt
     * @param {MemoryNote['scope']} [changes.scope] Who may know it. Something from an exchange becomes a note with this, and does not depend on the chat any more
     * @param {ChatRef|null} ref Chat that is open
     * @param {string} persona Persona that is talking
     * @returns {Promise<string>} Its id from now on, empty if it does not exist or can't have this scope
     */
    async edit(id, { text, isPinned, scope }, ref, persona) {
        const found = await this.#find(id);
        if (!found) {
            return '';
        }
        const { notes, chats } = this.state;
        const note = found.noteId ? notes[id] : null;
        // Who it is about stays the same, also if another chat is open.
        const place = note ?? { ...chats[found.chat], chat: found.chat, persona: found.unit.persona };
        const { avatar, group } = place.avatar || place.group ? place : ref ?? {};
        const newScope = scope && this.#getNoteScope(scope, { avatar, group, persona: place.persona ?? persona, chat: place.chat ?? (ref && this.#findChat(ref)) });
        if (scope && !newScope) {
            return '';
        }
        let newId = id;
        if (note) {
            notes[id] = { text: text ?? note.text, isPinned: isPinned ?? note.isPinned, date: note.date, ...newScope ?? this.#getNoteScope(note.scope, note) };
        } else {
            const isChanged = await this.#changeFact(found, id, fact => {
                const newText = text ?? fact.text;
                const changed = { text: newText, isPinned: isPinned ?? fact.isPinned, isEdited: fact.isEdited || newText !== fact.text };
                if (!newScope) {
                    newId = getFactId(found.unit.source, newText);
                    return changed;
                }
                newId = createNoteId();
                notes[newId] = { text: newText, isPinned: changed.isPinned, date: new Date(found.unit.time || Date.now()).toISOString(), ...newScope };
                return null;
            });
            if (!isChanged) {
                return '';
            }
        }
        this.store.save();
        this.wake();
        return newId;
    }

    /**
     * @param {MemoryNote['scope']} scope Who may know a note
     * @param {{ avatar?: string, group?: string, persona?: string|null, chat?: string|null }} place Whose note it is
     * @returns {Pick<MemoryNote, 'scope'|'avatar'|'group'|'persona'|'chat'>|null} What has to be saved for it, null if something is missing
     */
    #getNoteScope(scope, { avatar, group, persona, chat }) {
        const needsOwner = ['character', 'relationship'].includes(scope);
        const needsPersona = ['persona', 'relationship'].includes(scope);
        if ((needsOwner && !avatar && !group) || (needsPersona && !persona) || (scope === 'chat' && !chat)) {
            return null;
        }
        return {
            scope,
            ...(needsPersona ? { persona } : {}),
            ...(needsOwner ? (group ? { group } : { avatar }) : {}),
            ...(scope === 'chat' ? { chat } : {}),
        };
    }

    /**
     * Adds a memory that the user wrote.
     * @param {object} note
     * @param {string} note.text Text
     * @param {MemoryNote['scope']} note.scope Who may know it
     * @param {boolean} [note.isPinned] Whether it is always in the prompt
     * @param {ChatRef|null} ref Chat that is open
     * @param {string} persona Persona that is talking
     * @returns {Promise<string>} Its id, empty if there is no chat to add it to
     */
    async addNote({ text, scope, isPinned = false }, ref, persona) {
        await this.#readChats();
        const chat = scope === 'chat' && ref ? await this.#followChat(ref) : null;
        const place = this.#getNoteScope(scope, { ...ref, persona, chat });
        if (!place) {
            return '';
        }
        const id = createNoteId();
        this.state.notes[id] = { text, isPinned, date: new Date().toISOString(), ...place };
        this.store.save();
        this.wake();
        return id;
    }

    /**
     * Deletes all memories and notes. Chats are not touched, and only what comes next is learned. Servers that were used
     * before keep their copy. They may have another key, so nothing is sent to them, but the user can go back and delete it there.
     */
    async clear() {
        await this.#changeStopped(async () => {
            if (!this.state.settings.local && this.#target) {
                await this.#getClient().deleteBank();
            }
            // Also if it is not used or not installed any more
            await this.local?.clear();
            await this.#readChats();
            for (const [id, chat] of Object.entries(this.state.chats)) {
                if (chat.deleted) {
                    this.#removeChat(id);
                } else {
                    chat.since = this.#getEnd(this.#views.get(id).units);
                }
            }
            delete this.state.banks.local;
            Object.assign(this.state, { startedAt: Date.now(), bank: createBankId(), lastViews: {}, documents: {}, notes: {}, corrections: {}, skipped: [], unconsolidated: 0, requested: 0 });
            this.#restorable.clear();
            this.store.save();
        });
    }
}
