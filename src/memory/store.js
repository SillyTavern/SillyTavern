import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

const VERSION = 1;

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
 * @property {boolean} [isRelearning] Whether the user wants to learn it again. Until it is its turn, the old version is used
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
 * @property {MemorySettings} settings
 * @property {number} startedAt When memory was turned on or cleared the last time. A chat that began later is learned as a whole
 * @property {string} bank Id of the memory bank in Hindsight
 * @property {Record<string, string>} banks Banks that were used before, by the server they are on
 * @property {Record<string, SavedChat>} chats
 * @property {Record<string, SavedDocument>} documents By document id: the key of a unit, or the id of something that the user wrote
 * @property {Record<string, MemoryNote>} notes
 * @property {Record<string, MemoryFact[]>} corrections What counts instead of what was learned from a unit, by its source.
 * Empty if the unit was forgotten
 * @property {number} unconsolidated Changes since the last consolidation
 */

/** @returns {string} Id for a new memory bank */
export function createBankId() {
    return `sillytavern-${crypto.randomUUID()}`;
}

/** Keeps what SillyTavern knows about the memories of one user in a file. The chats themselves stay the truth. */
export class MemoryStore {
    /**
     * @param {string} directory Folder for the file
     */
    constructor(directory) {
        this.file = path.join(directory, 'state.json');
        /** @type {MemoryState} */
        this.state = this.#load();
    }

    /** @returns {MemoryState} */
    #load() {
        let text;
        try {
            text = fs.readFileSync(this.file, 'utf8');
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
            return {
                version: VERSION,
                settings: { ...DEFAULT_SETTINGS },
                startedAt: Date.now(),
                bank: createBankId(),
                banks: {},
                chats: {}, documents: {}, notes: {}, corrections: {}, unconsolidated: 0,
            };
        }
        // Without this file nobody knows which memories are whose. So it is never replaced if it can't be read.
        const state = JSON.parse(text);
        if (state?.version !== VERSION || !state.settings || !state.bank || !state.chats || !state.documents || !state.notes) {
            throw new Error('The memory file is corrupted or from another version of SillyTavern');
        }
        state.settings = { ...DEFAULT_SETTINGS, ...state.settings };
        state.corrections ??= {};
        state.banks ??= {};
        return state;
    }

    save() {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        writeFileAtomicSync(this.file, JSON.stringify(this.state, null, 4), 'utf8');
    }
}
