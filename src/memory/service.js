import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { getChatData } from '../endpoints/chats.js';
import { isPathUnderParent, tryParse } from '../util.js';
import { getFactText, HindsightClient, HindsightError } from './hindsight.js';
import { createBankId, MemoryStore } from './store.js';
import { CHAT_MODE, getCharacterTag, getChatLearns, getChatMode, getChatTag, getChatUnits, getPersonaTag, getRelationshipTag, GLOBAL_TAG, shortHash } from './units.js';

/** @typedef {import('./store.js').ChatRef} ChatRef */
/** @typedef {import('./store.js').SavedChat} SavedChat */
/** @typedef {import('./store.js').MemoryNote} MemoryNote */
/** @typedef {Omit<import('./units.js').MemoryUnit, 'text'|'context'|'people'>} UnitInfo */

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
 * @property {MemoryNote} [note] The note, if the user wrote it
 */

/** The last exchange of an open chat is often swiped or edited. It is learned when the chat goes on, is left, or rests this long. */
const SETTLE_TIME = 10 * 60 * 1000;
/** How often to look whether Hindsight is done. */
const POLL_TIME = 2000;
const RETRY_TIME = 5000;
const MAX_RETRY_TIME = 5 * 60 * 1000;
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

const delayAfter = tries => Math.min(RETRY_TIME * 2 ** (tries - 1), MAX_RETRY_TIME);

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
     * @param {import('../users.js').UserDirectoryList} directories Folders of the user
     * @param {object} [options]
     * @param {() => string} [options.getApiKey] Gets the key for Hindsight
     * @param {(getModel: () => import('./model-relay.js').MemoryModel|null) => import('./local-server.js').LocalHindsight} [options.createLocalServer] Creates the Hindsight that SillyTavern can run itself
     * @param {(url: string, bank: string, key: string) => HindsightClient} [options.createClient] For tests
     * @param {number} [options.settleTime] For tests
     * @param {number} [options.pollTime] For tests
     */
    constructor(directories, { getApiKey = () => '', createLocalServer, createClient, settleTime = SETTLE_TIME, pollTime = POLL_TIME } = {}) {
        this.directories = directories;
        this.store = new MemoryStore(directories.memory);
        this.getApiKey = getApiKey;
        this.local = createLocalServer?.(() => this.state.settings.model) ?? null;
        this.createClient = createClient ?? ((url, bank, key) => new HindsightClient(url, bank, key));
        this.settleTime = settleTime;
        this.pollTime = pollTime;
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

    /** Where the memories are kept, empty if nothing is chosen. With another place, everything has to be learned again. */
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
            throw new Error('The chat is not in the chat folder');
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
                const units = getChatUnits(messages, this.#unitOptions).map(unit => ({ ...unit, text: undefined, context: undefined, people: undefined }));
                const mode = getChatMode(metadata, chat.defaultMode);
                const learns = mode !== CHAT_MODE.OFF && getChatLearns(metadata, chat.defaultMode);
                if (learns && chat.isPrivate) {
                    // What was written while the chat was private stays private.
                    const isSkipped = new Set(chat.skipped);
                    chat.skipped = units.map(x => x.key).filter(x => isSkipped.has(x) || !this.state.documents[x]);
                }
                if (learns === !!chat.isPrivate) {
                    chat.isPrivate = !learns;
                    isChanged = true;
                }
                this.#views.set(id, { stamp, mode, learns, units, changed: stat.mtimeMs, unreadable: false });
                if (metadata.integrity && metadata.integrity !== chat.integrity) {
                    chat.integrity = metadata.integrity;
                    isChanged = true;
                }
            } catch (error) {
                console.warn('Memory: a chat can not be read.', error.message);
                this.#views.set(id, { stamp, mode: CHAT_MODE.OFF, learns: false, units: [], changed: stat.mtimeMs, unreadable: true });
            }
        }
        if (isChanged) {
            this.store.save();
        }
    }

    /**
     * Keeps what was learned from a chat that was deleted, if the user wants that or has to be asked.
     * @param {string} id Chat
     * @returns {boolean} False if there is nothing to keep. Also if the chat was deleted before it was read since the start
     */
    #keepDeletedChat(id) {
        const { deletedChats } = this.state.settings;
        const view = this.#views.get(id);
        const units = view?.units.filter(x => this.state.documents[x.key]?.state === 'ready') ?? [];
        // What only this chat knew would be of no use to any other.
        if (deletedChats === 'forget' || view?.mode !== CHAT_MODE.SHARED || !units.length) {
            return false;
        }
        const chat = this.state.chats[id];
        this.#removeNotes(id);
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
        this.#views.delete(id);
        delete this.state.chats[id];
        this.#removeNotes(id);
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
        const isNew = units.length <= 1 || units.every(x => x.time > this.state.startedAt);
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

    /** @returns {Map<string, WantedMemory>} All memories that should exist, by document id */
    #getWanted() {
        /** @type {Map<string, WantedMemory>} */
        const wanted = new Map();
        const forgotten = new Set(this.state.forgotten);
        for (const [id, { since, skipped, deleted }] of Object.entries(this.state.chats)) {
            const view = this.#views.get(id);
            if (!view || view.mode === CHAT_MODE.OFF) {
                continue;
            }
            const isSkipped = new Set(skipped);
            const isKnown = key => ['ready', 'retaining'].includes(this.state.documents[key]?.state);
            for (const unit of view.units) {
                const isAllowed = view.learns ? !isSkipped.has(unit.key) : isKnown(unit.key) && !isSkipped.has(unit.key);
                if (isAllowed && (deleted || since === 0 || unit.time > since) && !forgotten.has(unit.key)) {
                    const memory = wanted.get(unit.key) ?? { tag: '', persona: unit.persona, holders: [] };
                    memory.holders.push({ id, unit });
                    wanted.set(unit.key, memory);
                }
            }
        }
        for (const memory of wanted.values()) {
            // One scope for each memory, even if several branches contain it. Hindsight has to work through it again for another one.
            const shared = memory.holders.find(x => this.#views.get(x.id).mode === CHAT_MODE.SHARED);
            memory.tag = shared ? getRelationshipTag(this.state.chats[shared.id], memory.persona) : getChatTag(memory.holders[0].id);
        }
        for (const [id, note] of Object.entries(this.state.notes)) {
            wanted.set(id, { tag: this.#getNoteTag(note), persona: note.persona ?? null, holders: [], note });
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
     * @returns {Map<string, WantedMemory>} Memories that Hindsight has and that this chat may know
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

        return new Map([...this.#getWanted()].filter(([key, memory]) => this.state.documents[key]?.state === 'ready' && isVisible(memory)));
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
            throw new HindsightError('Hindsight is starting. The first time, this can take a few minutes');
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
        this.#running = this.#work().finally(() => { this.#running = null; });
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
        for (const id of existing) {
            this.state.documents[id] ??= { state: 'ready', tag: '' };
        }
        for (const [id, document] of Object.entries(this.state.documents)) {
            if (document.state === 'ready' && !existing.has(id)) {
                delete this.state.documents[id];
            }
        }
        this.store.save();
        this.#prepared = target;
        // Done now, or the first reply would have to wait for it. It does not matter whether something is found.
        await client.recall('hello', [GLOBAL_TAG], { maxTokens: 100, timeout: FIRST_RECALL_TIMEOUT }).catch(error => console.debug('Memory:', error.message));
    }

    /**
     * One step of the work.
     * @returns {Promise<number|null>} Milliseconds until the next step, null if there is nothing left to do
     */
    async #compare() {
        if (this.#isUsingLocal && this.local?.isEmpty && Object.keys(this.state.documents).length) {
            // A backup does not contain the database. Everything is learned again.
            Object.assign(this.state, { bank: createBankId(), documents: {}, unconsolidated: 0 });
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

        let isBusy = learning > 0;
        const delays = [];
        if (!await this.#removeAndMove(client, wanted)) {
            isBusy = true;
        }

        let room = MAX_LEARNING - learning;
        for (const [id, memory] of wanted) {
            const document = documents[id];
            const isPaused = !this.state.settings.learn && !memory.note;
            if (isPaused || (document && document.state !== 'failed')) {
                continue;
            }
            const readyAt = Math.max(this.#getSettledAt(memory), document?.retryAt ?? 0);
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
            if (status === 'completed') {
                this.state.documents[id] = { state: 'ready', tag: document.tag };
                this.state.unconsolidated++;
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
        const { tag, tries = 0 } = this.state.documents[id];
        const count = error ? tries + 1 : tries;
        this.state.documents[id] = { state: 'failed', tag, error, tries: count, retryAt: error ? Date.now() + delayAfter(count) : 0 };
    }

    /**
     * @param {WantedMemory} memory Memory
     * @returns {number} When it may be learned
     */
    #getSettledAt({ holders }) {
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
     * @param {HindsightClient} client Client
     * @param {string} id Document id
     * @param {WantedMemory} memory Memory
     */
    async #learn(client, id, { tag, holders, note }) {
        const holder = holders.find(x => this.#views.get(x.id).learns);
        const source = note ?? (holder && getChatUnits(this.#readChat(this.state.chats[holder.id]).messages, this.#unitOptions).find(x => x.key === id));
        if (!source) {
            // The chat has just changed. The next step sees that.
            return;
        }
        const operation = crypto.randomUUID();
        // Saved first. Otherwise nobody knows about the document if SillyTavern is closed now.
        this.state.documents[id] = { state: 'retaining', tag, operation, tries: this.state.documents[id]?.tries ?? 0 };
        this.store.save();
        try {
            await client.retain({ id, text: source.text, context: source.context, people: source.people, date: source.date, tag, isVerbatim: !!note || !this.state.settings.extract }, operation);
        } catch (error) {
            const isRefused = error instanceof HindsightError && [400, 413, 422].includes(error.status);
            if (!isRefused) {
                throw error;
            }
            this.#setFailed(id, error.message);
            this.store.save();
        }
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
     * @param {number} request.maxTokens Space in the prompt
     * @returns {Promise<{ memories: object[], withheld: number }>} The most relevant memories from the oldest to the newest, and the number of results that this chat may not know
     */
    async recall({ chat: ref, persona, query, conversation = '', contextStart, maxTokens }) {
        const nothing = { memories: [], withheld: 0 };
        if (!this.isActive || !query.trim()) {
            return nothing;
        }
        await this.#readChats();
        const id = await this.#followChat(ref);
        const tags = new Set(id ? [...this.#getVisible(id, persona).keys()].map(x => this.state.documents[x].tag).filter(Boolean) : []);
        if (!tags.size) {
            return nothing;
        }
        // In one search, the last reply would drown what the user says now. Alone, "yes, that one" finds nothing.
        const client = this.#getClient();
        const queries = [query, conversation].filter((x, i, all) => x.trim() && all.indexOf(x) === i);
        const answers = await Promise.all(queries.map(x => client.recall(x, [...tags], { maxTokens: maxTokens * RECALL_RESERVE, timeout: RECALL_TIMEOUT })));
        const results = mergeResults(answers.map(x => x.results));
        const sourceFacts = Object.assign({}, ...answers.map(x => x.sourceFacts));

        // The search took a while. What counts is what the chats say now.
        await this.#readChats();
        if (!this.state.chats[id]) {
            return nothing;
        }
        const visible = this.#getVisible(id, persona);
        const inPrompt = new Set(this.#views.get(id).units.filter(x => x.lastIndex >= contextStart).map(x => x.key));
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
                const text = visible.get(documentIds[0]).note ? fact.text : getFactText(fact.text);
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
        // Things change. In this order, the last word on something comes last. It matters when it was said, not when it happened.
        const getDate = fact => fact.mentioned_at ?? fact.occurred_start ?? null;
        const getTime = ({ fact }) => Date.parse(getDate(fact)) || 0;
        memories.sort((a, b) => getTime(a) - getTime(b));
        return {
            withheld,
            memories: memories.map(({ fact, text, isSummary, documentIds }) => ({
                text,
                isSummary,
                date: getDate(fact),
                sources: documentIds.map(x => this.#describeSource(x, visible.get(x), id)),
            })),
        };
    }

    /**
     * @param {string} id Document id
     * @param {WantedMemory} memory Memory
     * @param {string} chatId Chat that is open
     * @returns {object} Where it comes from, for the interface
     */
    #describeSource(id, { holders, note }, chatId) {
        if (note) {
            return { id, note: note.scope };
        }
        const { id: holder, unit } = holders.find(x => x.id === chatId) ?? holders[0];
        const { avatar, group, file, deleted } = this.state.chats[holder];
        return { id, avatar, group, file, isDeleted: !!deleted, isOpenChat: holder === chatId, first: unit.firstIndex, last: unit.lastIndex, date: unit.date };
    }

    /**
     * Lists what is remembered from one chat.
     * @param {ChatRef} ref Chat
     * @returns {Promise<object[]>} Its exchanges with the facts that come from them, the newest first
     */
    async list(ref) {
        await this.#readChats();
        const id = this.#findChat(ref);
        if (!id) {
            return [];
        }
        const wanted = this.#getWanted();
        const units = this.#views.get(id).units.filter(x => wanted.has(x.key)).reverse();
        const documents = new Map(units.map(x => [x.key, this.state.documents[x.key]]));
        const tags = new Set([...documents.values()].filter(x => x?.state === 'ready' && x.tag).map(x => x.tag));
        /** @type {Map<string, string[]>} */
        const facts = new Map();
        for (const fact of tags.size && this.isActive ? await this.#getClient().listFacts([...tags]) : []) {
            facts.set(fact.document_id, [...facts.get(fact.document_id) ?? [], getFactText(fact.text)]);
        }
        return units.map(({ key }) => ({
            ...this.#describeSource(key, wanted.get(key), id),
            state: documents.get(key)?.state ?? (this.#getSettledAt(wanted.get(key)) > Date.now() ? 'resting' : 'waiting'),
            error: documents.get(key)?.error ?? '',
            facts: documents.get(key)?.state === 'ready' ? facts.get(key) ?? [] : [],
        }));
    }

    /**
     * @param {ChatRef|null} ref Chat that is open
     * @returns {Promise<object>} State of the memory, for the interface
     */
    async getStatus(ref) {
        const { settings, documents, notes } = this.state;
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
        const learned = view?.units.filter(x => wanted.has(x.key)) ?? [];
        return {
            // Without the connection of the model. It can contain headers that nobody else should see.
            settings: { ...settings, model: settings.model && { profile: settings.model.profile, name: settings.model.name } },
            isStarting: this.#isUsingLocal && !!this.local?.isStarting,
            modelProblem: this.#isUsingLocal && this.local?.modelProblem || '',
            problem,
            version: this.version,
            unreadable: [...this.#views.values()].filter(x => x.unreadable).length,
            ready: [...wanted.keys()].filter(isReady).length,
            waiting: [...wanted.keys()].filter(x => !isReady(x)).length,
            deleting: Object.keys(documents).filter(x => !wanted.has(x)).length,
            error: Object.values(documents).find(x => x.error)?.error ?? '',
            notes: Object.entries(notes).map(([noteId, { text, scope, persona, avatar, group, chat }]) =>
                ({ id: noteId, text, scope, persona, avatar, group, isOpenChat: !!chat && chat === id })),
            undecided: Object.entries(this.state.chats).filter(([, x]) => x.deleted?.isDecided === false)
                .map(([chatId, x]) => ({ id: chatId, avatar: x.avatar, group: x.group, file: x.file, count: x.deleted.units.length })),
            chat: view && { mode: view.mode, learns: view.learns, total: view.units.length, wanted: learned.length, ready: learned.filter(x => isReady(x.key)).length },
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
     * @param {boolean} [options.sendAgain] Whether it is fine to send the memories to another server
     * @returns {Promise<boolean>} False if the server is another one and the user has to decide first
     */
    async updateSettings(settings, { sendAgain = false } = {}) {
        const { local, url } = { ...this.state.settings, ...settings };
        const isOtherServer = (local ? 'local' : url) !== this.#target;
        if (isOtherServer && Object.keys(this.state.documents).length && !sendAgain) {
            return false;
        }
        await this.#changeStopped(async () => {
            if (isOtherServer) {
                this.state.bank = createBankId();
                this.state.documents = {};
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
        const { units } = this.#views.get(id);
        this.state.chats[id].since = learn ? 0 : this.#getEnd(units);
        delete this.state.chats[id].skipped;
        if (learn) {
            const keys = new Set(units.map(x => x.key));
            this.state.forgotten = this.state.forgotten.filter(x => !keys.has(x));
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
     * Forgets one exchange or deletes one note.
     * @param {string} id Document id
     * @returns {boolean} False if nothing with this id is remembered
     */
    forget(id) {
        if (!this.#getWanted().has(id)) {
            return false;
        }
        if (this.state.notes[id]) {
            delete this.state.notes[id];
        } else if (!this.state.forgotten.includes(id)) {
            this.state.forgotten.push(id);
        }
        this.store.save();
        this.wake();
        return true;
    }

    /**
     * Adds a memory that the user wrote.
     * @param {string} text Text
     * @param {MemoryNote['scope']} scope Who may know it
     * @param {ChatRef|null} ref Chat that is open
     * @param {string} persona Persona that is talking
     * @returns {Promise<string>} Its document id, empty if there is no chat to add it to
     */
    async addNote(text, scope, ref, persona) {
        await this.#readChats();
        const chat = scope === 'chat' && ref ? await this.#followChat(ref) : null;
        if ((scope === 'chat' && !chat) || (['character', 'relationship'].includes(scope) && !ref)) {
            return '';
        }
        const id = `note-${shortHash(crypto.randomUUID())}`;
        this.state.notes[id] = {
            text, scope, date: new Date().toISOString(),
            ...(['persona', 'relationship'].includes(scope) ? { persona } : {}),
            ...(['character', 'relationship'].includes(scope) ? (ref.group ? { group: ref.group } : { avatar: ref.avatar }) : {}),
            ...(chat ? { chat } : {}),
        };
        this.store.save();
        this.wake();
        return id;
    }

    /** Deletes all memories and notes. Chats are not touched, and only what comes next is learned. */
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
            Object.assign(this.state, { startedAt: Date.now(), bank: createBankId(), documents: {}, notes: {}, forgotten: [], unconsolidated: 0 });
            this.store.save();
        });
    }
}
