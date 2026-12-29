import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

const VERSION = 1;
/** Not part of a backup, see MemoryStore */
export const DECISIONS_FILE = 'decisions.json';

/**
 * @typedef {object} MemorySettings
 * @property {boolean} enabled
 * @property {boolean} local Whether SillyTavern runs Hindsight itself, instead of using the one at `url`
 * @property {string} url Address of Hindsight
 * @property {import('./model-relay.js').MemoryModel|null} model Language model for the Hindsight that SillyTavern runs
 * @property {boolean} learn Whether new messages are learned. What is known stays
 * @property {boolean} extract Whether a language model picks out what matters. Otherwise messages are kept as they are
 * @property {boolean} summarize Whether Hindsight combines memories into observations
 * @property {boolean} includeHidden Whether messages hidden from the prompt are learned
 * @property {string} newChats CHAT_MODE or PRIVATE_BY_DEFAULT, for chats that are opened for the first time
 * @property {'forget'|'keep'|'ask'} deletedChats What happens to the memories of a chat that is deleted
 */

/** @type {MemorySettings} */
const DEFAULT_SETTINGS = { enabled: false, local: true, url: '', model: null, learn: true, extract: true, summarize: false, includeHidden: false, newChats: 'shared', deletedChats: 'forget' };

/**
 * @typedef {object} ChatRef Where a chat is
 * @property {string} [avatar] Avatar file of the character, for a solo chat
 * @property {string} [group] Id of the group, for a group chat
 * @property {string} file Name of the chat file, without extension
 */

/**
 * @typedef {object} ChatMemory
 * @property {string} integrity Id that the chat file contains
 * @property {string|null} parent Id of the chat that this one is a branch of
 * @property {number} since Only messages after this time are learned
 * @property {string} [defaultMode] The setting for new chats from the time when this one was opened first
 * @property {boolean} [isPrivate] Whether nothing new was learned when it was read the last time
 * @property {string[]} [skipped] Sources of the units that were written while nothing was learned
 * @property {{ mode: string, units: object[], isDecided: boolean }} [deleted] What is left of a chat that was deleted, if its memories are kept.
 * Not decided if the user still has to be asked
 */

/** @typedef {ChatRef & ChatMemory} SavedChat */

/**
 * @typedef {object} SavedDocument What was sent to Hindsight
 * @property {'retaining'|'ready'|'failed'|'lost'} state Lost if it was learned, but is not in this Hindsight
 * @property {string} tag Scope that it has in Hindsight
 * @property {string} [operation] Id of the operation while it is learned
 * @property {number} [version] LEARNING_VERSION with which it was learned, 1 if it is missing
 * @property {boolean} [isRequested] Whether the user wants to learn it, maybe again. Until it is its turn, the old version is used if there is one
 * @property {string} [error] Why the last attempt failed
 * @property {number} [tries] Number of failed attempts
 * @property {number} [retryAt] When to try again
 */

/**
 * @typedef {object} MemoryNote A memory that the user wrote
 * @property {string} text
 * @property {'global'|'persona'|'character'|'relationship'|'chat'} scope
 * @property {string} [persona]
 * @property {string} [avatar]
 * @property {string} [group]
 * @property {string} [chat]
 * @property {string} date
 * @property {boolean} [isPinned] Whether it is always in the prompt
 */

/**
 * @typedef {object} MemoryFact One thing that an exchange says, in the version of the user
 * @property {string} text
 * @property {boolean} [isPinned] Whether it is always in the prompt
 * @property {boolean} [isEdited] Whether the user changed the text
 */

/**
 * @typedef {object} MemoryState
 * @property {number} version
 * @property {number} revision Goes up each time it is saved
 * @property {MemorySettings} settings
 * @property {number} startedAt When memory was turned on or cleared the last time. A chat that began later is learned as a whole
 * @property {string} bank Id of the memory bank in Hindsight
 * @property {Record<string, string>} banks Banks that were used before, by the server they are on
 * @property {Record<string, SavedChat>} chats
 * @property {Record<string, { mode: string, units: object[] }>} lastViews What the chats said the last time, if their memories may be kept without them
 * @property {Record<string, SavedDocument>} documents By document id: the key of a unit, or the id of something that the user wrote
 * @property {Record<string, MemoryNote>} notes
 * @property {Record<string, MemoryFact[]>} corrections What counts instead of what was learned from a unit, by its source.
 * Empty if the unit was forgotten
 * @property {string[]} skipped Like `skipped` of a chat, from chats that were deleted. They may be imported again
 * @property {number} unconsolidated Changes since the last consolidation
 * @property {number} [requested] How many documents were requested since none was left the last time, see `isRequested`
 * @property {boolean} [isRestored] Whether a part of it was lost, and it was not compared with Hindsight since
 */

class DamagedFileError extends Error { }

/** @returns {string} Id for a new memory bank */
export function createBankId() {
    return `sillytavern-${crypto.randomUUID()}`;
}

/**
 * @param {MemoryState} state State
 * @returns {string} Everything that nobody else knows. What was learned is not in it, because Hindsight can tell that
 */
function getDecisions({ revision, documents, lastViews, unconsolidated, requested, isRestored, ...decisions }) {
    return JSON.stringify(decisions);
}

/**
 * Keeps what SillyTavern knows about the memories of one user in a file. The chats themselves stay the truth.
 *
 * A second file contains only the decisions of the user. It replaces the first one if that is lost or damaged. It is not
 * part of a backup, so it also shows that the first one was replaced by an older one.
 */
export class MemoryStore {
    /**
     * @param {string} directory Folder for the files
     */
    constructor(directory) {
        this.file = path.join(directory, 'state.json');
        this.copy = path.join(directory, DECISIONS_FILE);
        /** What the second file contains */
        this.saved = '';
        /** @type {MemoryState} */
        this.state = this.#load();
    }

    /**
     * @param {string} file Path
     * @returns {MemoryState|null} Content, null if there is no such file. Throws if it is damaged
     */
    #read(file) {
        let text;
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
            return null;
        }
        let state = null;
        try {
            state = JSON.parse(text);
        } catch {
            // The same as if something is missing in it
        }
        if (!state?.version || !state.settings || !state.bank || !state.chats || !state.notes) {
            throw new DamagedFileError(`Memory data is corrupted: ${file}`);
        }
        if (state.version !== VERSION) {
            throw new Error(`Memory data is from another version of SillyTavern: ${file}`);
        }
        return {
            ...state,
            revision: state.revision ?? 0,
            settings: { ...DEFAULT_SETTINGS, ...state.settings },
            documents: state.documents ?? {}, corrections: state.corrections ?? {}, banks: state.banks ?? {}, lastViews: state.lastViews ?? {}, skipped: state.skipped ?? [],
        };
    }

    /** @returns {MemoryState} */
    #load() {
        let state = null;
        let copy = null;
        /** @type {Error|null} */
        let problem = null;
        const read = file => {
            try {
                return this.#read(file);
            } catch (error) {
                if (!(error instanceof DamagedFileError)) {
                    throw error;
                }
                problem = error;
                return null;
            }
        };
        copy = read(this.copy);
        problem = null;
        state = read(this.file);
        if (copy) {
            this.saved = getDecisions(copy);
        }
        if (copy && (!state || state.revision < copy.revision)) {
            console.warn(`Memory: ${this.file} is ${problem ? 'damaged' : state ? 'older than expected' : 'missing'}. What was changed since is taken from ${this.copy}`);
            return this.#merge(copy, state);
        }
        // Without this file nobody knows which memories are whose. So it is never replaced if it can't be read.
        if (problem) {
            throw problem;
        }
        return state ?? {
            version: VERSION,
            revision: 0,
            settings: { ...DEFAULT_SETTINGS },
            startedAt: Date.now(),
            bank: createBankId(),
            banks: {},
            skipped: [],
            chats: {}, lastViews: {}, documents: {}, notes: {}, corrections: {}, unconsolidated: 0,
        };
    }

    /**
     * Brings an older state up to date. What the user has deleted since then comes back with a backup, but not what was
     * learned from a message and then changed, forgotten, or kept private.
     * @param {MemoryState} copy The newest decisions
     * @param {MemoryState|null} old State from a backup, null if there is none
     * @returns {MemoryState} State
     */
    #merge(copy, old) {
        const { local, url, model } = copy.settings;
        const getFile = ({ avatar, group, file }) => JSON.stringify([avatar, group, file]);
        // One that was deleted and imported again has another id now.
        const files = new Set(Object.values(copy.chats).map(getFile));
        return {
            ...copy,
            settings: { ...copy.settings, ...old?.settings, local, url, model },
            chats: { ...Object.fromEntries(Object.entries(old?.chats ?? {}).filter(([, x]) => !files.has(getFile(x)))), ...copy.chats },
            notes: { ...old?.notes, ...copy.notes },
            corrections: { ...old?.corrections, ...copy.corrections },
            skipped: [...new Set([...old?.skipped ?? [], ...copy.skipped])],
            lastViews: old?.lastViews ?? {},
            // Nobody knows how the rest of it went on.
            documents: Object.fromEntries(Object.entries(old?.documents ?? {}).filter(([, x]) => ['ready', 'lost'].includes(x.state))
                .map(([id, { state, tag, version }]) => [id, { state, tag, version }])),
            unconsolidated: 0,
            isRestored: true,
        };
    }

    save() {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        this.state.revision++;
        writeFileAtomicSync(this.file, JSON.stringify(this.state, null, 4), 'utf8');
        // Second, because it must never be newer.
        const decisions = getDecisions(this.state);
        if (decisions !== this.saved) {
            writeFileAtomicSync(this.copy, JSON.stringify({ ...JSON.parse(decisions), revision: this.state.revision }, null, 4), 'utf8');
            this.saved = decisions;
        }
    }
}
