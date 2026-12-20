import crypto from 'node:crypto';

/**
 * Turns a saved chat into the pieces that memory is made of.
 *
 * A unit is one exchange: the user's message(s) and the replies to them. Its key is a hash of everything in it and of
 * what is sent along to understand it, so a unit never changes. An edit, a swipe or a deleted message makes the old unit
 * disappear and a new one appear. Going back to an earlier swipe brings back the same key. The saved chat needs no
 * message ids for this, and chats from any version work.
 */

/**
 * Raise this when units are learned in a better way. What was learned before stays in use, and the user is offered to
 * learn it again, because that costs money.
 */
export const LEARNING_VERSION = 1;
/** Part of every key. Never change it: all keys would be new, and everything would be learned again without asking. */
const KEY_VERSION = 2;
/** An exchange that gets longer than this is split between two messages. */
const MAX_UNIT_LENGTH = 8000;
/** How many exchanges before it are sent along, and how much of them. */
const CONTEXT_EXCHANGES = 2;
const MAX_CONTEXT_LENGTH = 2000;

// Measured with Hindsight 1.3: 842 requests had 4049 tokens on average, and the answers 493. Most of it is its own instructions.
const TOKENS_PER_REQUEST = 4100;
/** Hindsight sends longer texts in several requests. */
const CHARACTERS_PER_REQUEST = 3000;
const CHARACTERS_PER_TOKEN = 4;

/** How a chat takes part in memory. */
export const CHAT_MODE = Object.freeze({
    /** Shares its memories with the other chats of the same character and persona. */
    SHARED: 'shared',
    /** A branch: knows what the other chats know, but keeps what happens in it to itself. */
    BRANCH: 'branch',
    /** Only knows itself. */
    ISOLATED: 'isolated',
    /** Learns nothing and gets no memories. What was learned from it before is kept, but not used anywhere. */
    OFF: 'off',
});

/** Instead of a CHAT_MODE for new chats: they know what the others know, but nothing is learned from them. */
export const PRIVATE_BY_DEFAULT = 'private';

/** Where the extension keeps its choice for a chat inside `chat_metadata`. */
export const CHAT_METADATA_KEY = 'long_term_memory';

export const GLOBAL_TAG = 'global';

/**
 * @typedef {object} MemoryUnit
 * @property {string} key Hash of the content and the context. Also the id of the document in Hindsight
 * @property {string} source Hash of only its own messages. What the user decides about a unit belongs to this, so it
 * stays when something before it is edited
 * @property {string} text The exchange as text, one "Name: message" per message
 * @property {string} context What was said right before. Only helps to understand the text
 * @property {{ users: string[], characters: string[] }} people Names of everyone who speaks in the text or the context
 * @property {string|null} persona Identity of the persona that spoke, or null if only characters did
 * @property {string} date Date of the first message as it is saved
 * @property {number} time Time of the last message, 0 if the saved date can't be read
 * @property {number} firstIndex Index of the first message in the chat
 * @property {number} lastIndex Index of the last message in the chat
 */

/**
 * @param {string} value Any text
 * @returns {string} Short, stable id that is safe to use in a Hindsight tag
 */
export function shortHash(value) {
    return crypto.createHash('sha256').update(value).digest('hex').slice(0, 20);
}

/**
 * Gets the identity of the persona that wrote a message. The avatar file is the identity, because names can be changed
 * and used twice. Messages of a user without a persona have no avatar, so only the name is left.
 * @param {object} message Saved message
 * @returns {string} Persona identity
 */
export function getMessagePersona(message) {
    const [, query] = String(message.force_avatar ?? '').split('?');
    const params = new URLSearchParams(query ?? '');
    const file = params.get('type') === 'persona' ? params.get('file') : null;
    return file ? `avatar:${file}` : `name:${message.name ?? ''}`;
}

/**
 * @param {object} message Saved message
 * @param {boolean} includeHidden Whether messages hidden from the prompt are remembered
 * @returns {boolean} Whether the message is part of the story
 */
function isStoryMessage(message, includeHidden) {
    if (typeof message?.mes !== 'string' || !message.mes.trim()) {
        return false;
    }
    // Notices of the app are also hidden messages, but they have a type.
    return !message.is_system || (includeHidden && !message.extra?.type);
}

/**
 * Splits a saved chat into units.
 * @param {object[]} messages Messages of the chat, without the header
 * @param {object} [options]
 * @param {boolean} [options.includeHidden] Whether messages hidden from the prompt are remembered
 * @param {(unit: MemoryUnit) => boolean} [options.isAllowed] Whether something may be the context of what follows
 * @returns {MemoryUnit[]} Units in the order of the chat
 */
export function getChatUnits(messages, { includeHidden = false, isAllowed = () => true } = {}) {
    /** @type {{ message: object, index: number }[][]} */
    const exchanges = [];
    let current = [];
    let length = 0;
    let hasReply = false;
    let hasUser = false;

    const finish = () => {
        if (current.length) {
            exchanges.push(current);
        }
        current = [];
        length = 0;
        hasReply = false;
    };

    messages.forEach((message, index) => {
        if (!isStoryMessage(message, includeHidden)) {
            return;
        }
        // The greeting has no user message before it. It belongs to the first exchange.
        const startsExchange = message.is_user && hasReply && hasUser;
        if (startsExchange || (length > 0 && length + message.mes.length > MAX_UNIT_LENGTH)) {
            finish();
        }
        current.push({ message, index });
        length += message.mes.length;
        hasReply ||= !message.is_user;
        hasUser ||= !!message.is_user;
    });
    finish();

    // A chat in which the user never wrote anything is only a greeting that was looked at.
    if (!hasUser) {
        return [];
    }

    /** @type {string|null} */
    let persona = null;
    const units = [];
    /** @type {{ persona: string|null, exchange: { message: object, index: number }[], unit: MemoryUnit }[]} */
    let previous = [];
    const toText = list => list.map(({ message }) => `${message.name}: ${message.mes.trim()}`).join('\n');
    const firstUserIndex = messages.findIndex(x => x.is_user && isStoryMessage(x, includeHidden));
    for (const exchange of exchanges) {
        // The greeting is the same in every new chat with a character, so it would be learned again and again.
        const story = exchange.filter(x => x.index >= firstUserIndex);
        if (!story.length) {
            continue;
        }
        const userMessage = exchange.find(x => x.message.is_user)?.message;
        persona = userMessage ? getMessagePersona(userMessage) : persona;
        // Never what another persona said, because a name from it may get into the memories of this one.
        previous = previous.filter(x => x.persona === persona).slice(-CONTEXT_EXCHANGES);
        const greeting = exchange.filter(x => x.index < firstUserIndex);
        const before = [...previous.flatMap(x => x.exchange), ...greeting];
        // The key does not depend on this, because nothing has to be learned again if it changes.
        const context = [...previous.filter(x => isAllowed(x.unit)).flatMap(x => x.exchange), ...greeting];
        const getNames = isUser => [...new Set([...context, ...story].filter(x => !!x.message.is_user === isUser).map(x => String(x.message.name)))];
        const last = exchange[exchange.length - 1];
        const time = Date.parse(String(last.message.send_date ?? ''));
        const toContent = list => list.map(({ message }) => [message.is_user ? 'user' : 'character', String(message.send_date ?? ''), message.mes]);
        const unit = {
            key: shortHash(JSON.stringify([KEY_VERSION, toContent(before), toContent(story)])),
            source: shortHash(JSON.stringify(toContent(story))),
            text: toText(story),
            context: toText(context).slice(-MAX_CONTEXT_LENGTH),
            people: { users: getNames(true), characters: getNames(false) },
            persona,
            date: String(exchange[0].message.send_date ?? ''),
            time: Number.isFinite(time) ? time : 0,
            firstIndex: exchange[0].index,
            lastIndex: last.index,
        };
        units.push(unit);
        previous.push({ persona, exchange, unit });
    }
    return units;
}

/**
 * @param {MemoryUnit} unit Unit
 * @returns {number} About how many tokens a language model needs to learn it, without summaries
 */
export function estimateTokens({ text, context }) {
    const requests = Math.max(Math.ceil(text.length / CHARACTERS_PER_REQUEST), 1);
    return Math.round(requests * (TOKENS_PER_REQUEST + context.length / CHARACTERS_PER_TOKEN) + text.length / CHARACTERS_PER_TOKEN);
}

/**
 * Reads how a chat takes part in memory.
 * @param {object} metadata Saved `chat_metadata`
 * @param {string} [defaultMode] One of CHAT_MODE or PRIVATE_BY_DEFAULT. Used if nothing was chosen for this chat
 * @returns {string} One of CHAT_MODE
 */
export function getChatMode(metadata, defaultMode = CHAT_MODE.SHARED) {
    defaultMode = defaultMode === PRIVATE_BY_DEFAULT ? CHAT_MODE.SHARED : defaultMode;
    const saved = metadata?.[CHAT_METADATA_KEY];
    const mode = Object.values(CHAT_MODE).includes(saved?.mode) ? saved.mode : null;
    // A branch copies the metadata of its parent. What the parent shares does not decide for another timeline.
    const isOwnChoice = !!mode && saved.chat === metadata.integrity;
    if (mode && (isOwnChoice || mode !== CHAT_MODE.SHARED)) {
        return mode;
    }
    return metadata?.main_chat && defaultMode === CHAT_MODE.SHARED ? CHAT_MODE.BRANCH : defaultMode;
}

/**
 * Reads whether something new may be learned from a chat. A branch of a private chat is private too.
 * @param {object} metadata Saved `chat_metadata`
 * @param {string} [defaultMode] Used if nothing was chosen for this chat
 * @returns {boolean} False if this chat is private
 */
export function getChatLearns(metadata, defaultMode) {
    return metadata?.[CHAT_METADATA_KEY]?.learn ?? defaultMode !== PRIVATE_BY_DEFAULT;
}

/**
 * @param {string} chatId Id of the chat in the memory store
 * @returns {string} Tag for what only this chat knows
 */
export function getChatTag(chatId) {
    return `chat:${shortHash(chatId)}`;
}

/**
 * @param {{ avatar?: string, group?: string }} chat Character or group of the chat
 * @param {string|null} persona Persona identity
 * @returns {string} Tag for what a character or group shares with one persona
 */
export function getRelationshipTag({ avatar, group }, persona) {
    return `${group ? 'group' : 'relationship'}:${shortHash(JSON.stringify([group || avatar, persona]))}`;
}

/**
 * @param {string|null} persona Persona identity
 * @returns {string} Tag for notes about this persona
 */
export function getPersonaTag(persona) {
    return `persona:${shortHash(String(persona))}`;
}

/**
 * @param {string} avatar Avatar file of the character
 * @returns {string} Tag for notes that this character knows with every persona
 */
export function getCharacterTag(avatar) {
    return `character:${shortHash(avatar)}`;
}
