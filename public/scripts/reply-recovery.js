import { characters, chat, deleteLastMessage, Generate, getCurrentChatId, getRequestHeaders, isGenerating, isStreamingEnabled, main_api, online_status, swipe, syncSwipeToMes, this_chid } from '../script.js';
import { SWIPE_DIRECTION, SWIPE_SOURCE } from './constants.js';
import { event_types, eventSource } from './events.js';
import { selected_group } from './group-chats.js';
import { t } from './i18n.js';
import { oai_settings } from './openai.js';
import { trackRequest } from './resumable-fetch.js';
import { getStringHash, timestampToMoment } from './utils.js';

/**
 * Brings back replies whose page is gone, such as when a phone ended the browser's tab in the background.
 *
 * The page notes every chat reply it waits for. When the chat is opened again, SillyTavern generates as usual,
 * but the request picks up the answer the server kept instead of asking the model again (see resumable-fetch.js).
 * So everything that belongs to a reply, such as formatting, tool calls and saving, works the same.
 * Extensions can do the same for what they add to a chat, such as images (see trackPending and registerRecovery).
 */

const STORAGE_KEY = 'PendingReplies';
const CHANNEL = 'st_pending_replies';
/** How long other tabs have to say that they still wait for a reply, in milliseconds */
const OTHER_TABS_TIME = 300;
/** After this time the server has no answer any longer, in milliseconds */
const MAX_AGE = 24 * 60 * 60 * 1000;
/** Generation types that write into the chat */
const CHAT_TYPES = ['normal', 'regenerate', 'swipe', 'continue'];

/**
 * @typedef {object} PendingReply
 * @property {string} id ID of the request
 * @property {string} chatId Chat
 * @property {string} owner Group ID or avatar of the character
 * @property {string} speaker Avatar of the character that replies
 * @property {'reply'|'swipe'|'continue'} kind What the reply is for
 * @property {number} length Number of messages when the request was sent
 * @property {number} anchor Hash of the last message that the reply doesn't change
 * @property {number|null} swipeId Number of the new swipe
 * @property {string} format Settings that decide how the answer is read
 * @property {number} date When the request was sent
 */

/**
 * @typedef {object} PendingExtra Something besides a reply, such as an image
 * @property {string} id ID of the request
 * @property {string} chatId Chat
 * @property {string} owner Group ID or avatar of the character
 * @property {string} [speaker] Avatar of the character, if it isn't a group chat
 * @property {string} kind What it is, such as `image`
 * @property {object} data What its recovery needs to know
 * @property {number} date When the request was sent
 */

/**
 * @typedef {object} ActiveReply
 * @property {string} id ID of the request. `/api/resumable/attach` answers to it until the page has the whole reply.
 * @property {string} chatId Chat
 * @property {string|null} groupId Group, if it's a group chat
 * @property {string} [avatar] Avatar of the character that replies
 * @property {string} kind `reply`, `swipe` or `continue`, or something an extension adds to the chat, such as `image`
 * @property {number} date When the request was sent
 */

/** Requests this page waits for, by ID @type {Map<string, ActiveReply>} */
const active = new Map();
/** How to bring back what isn't a reply, by kind @type {Map<string, (note: PendingExtra) => Promise<boolean|void>>} */
const recoveries = new Map();
/** IDs of what is being brought back @type {Set<string>} */
const starting = new Set();
/** @type {PendingReply|null} Picked up by the next request */
let resuming = null;
let isRecovering = false;

/** @returns {Record<string, PendingReply & PendingExtra>} Noted replies by request ID */
function readNotes() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
    } catch {
        return {};
    }
}

/** @param {(notes: Record<string, object>) => void} change Changes the noted replies */
function changeNotes(change) {
    const notes = readNotes();
    change(notes);
    try {
        Object.keys(notes).length ? localStorage.setItem(STORAGE_KEY, JSON.stringify(notes)) : localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
        console.warn('Could not note a pending reply', error);
    }
}

const forget = (/** @type {string} */ id) => changeNotes(notes => { delete notes[id]; });

const getOwner = () => selected_group ?? characters[this_chid]?.avatar;

const getFormat = () => [main_api, main_api === 'openai' ? oai_settings.chat_completion_source : '', isStreamingEnabled()].join('|');

/**
 * @param {number} length Number of messages the chat had
 * @param {string} kind What the reply is for
 * @returns {number} Hash of the last message that the reply doesn't change
 */
const getAnchor = (length, kind) => getStringHash(chat[kind === 'swipe' ? length - 2 : length - 1]?.mes ?? '');

/**
 * Lists the chat replies, and what else will be added to a chat, that this page waits for and the server would finish without it.
 * An app around the page can ask the server for them while the page is suspended, for example to tell the user that a reply is ready.
 * Empty while replies aren't recovered (see overrideReplyRecovery).
 * @returns {ActiveReply[]} Replies, oldest first
 */
export function getPendingReplies() {
    return [...active.values()].map(reply => ({ ...reply }));
}

const reportPendingReplies = () => { eventSource.emit(event_types.PENDING_REPLIES_CHANGED, getPendingReplies()); };

/**
 * Notes the reply that is about to be requested, so it can be brought back if this page goes away.
 * @param {string} type Generation type
 * @param {AbortSignal} signal Signal of the request
 */
export function trackReply(type, signal) {
    if (!CHAT_TYPES.includes(type ?? 'normal')) return;

    const resumed = resuming;
    resuming = null;
    const kind = type === 'swipe' || type === 'continue' ? type : 'reply';
    track(signal, {
        chatId: getCurrentChatId(),
        owner: getOwner(),
        speaker: characters[this_chid]?.avatar,
        kind,
        length: chat.length,
        anchor: getAnchor(chat.length, kind),
        swipeId: kind === 'swipe' ? chat.at(-1)?.swipe_id : null,
        format: getFormat(),
        date: Date.now(),
    }, resumed);
}

/**
 * Notes something besides a reply that is about to be requested for the open chat, such as an image.
 * If this page goes away, the recovery registered for its kind brings it back.
 * @param {AbortSignal} signal Signal of the request, which has to be sent with fetchGeneration
 * @param {string} kind What it is
 * @param {object} data What its recovery needs to know. Has to survive JSON.
 * @param {PendingExtra|null} resumed The note that is being brought back. The request then picks up its answer.
 */
export function trackPending(signal, kind, data, resumed = null) {
    track(signal, { chatId: getCurrentChatId(), owner: getOwner(), speaker: characters[this_chid]?.avatar, kind, data, date: Date.now() }, resumed);
}

/**
 * @param {AbortSignal} signal Signal of the request
 * @param {Omit<PendingReply, 'id'>|Omit<PendingExtra, 'id'>} note What is requested
 * @param {PendingReply|PendingExtra|null} resumed The note that is being brought back
 */
function track(signal, note, resumed) {
    const groupId = selected_group ?? null;
    trackRequest(signal, {
        resumeId: resumed?.id,
        onSend: (id) => {
            active.set(id, { id, chatId: note.chatId, groupId, avatar: note.speaker, kind: note.kind, date: resumed?.date ?? note.date });
            if (!resumed) changeNotes(notes => { notes[id] = { id, ...note }; });
            reportPendingReplies();
        },
        onEnd: (id, isOver) => {
            active.delete(id);
            if (isOver) forget(id);
            reportPendingReplies();
        },
    });
}

/**
 * @param {string} id ID of the request
 * @returns {Promise<boolean>} Whether another tab still waits for it
 */
async function isActiveElsewhere(id) {
    if (typeof BroadcastChannel !== 'function') return false;
    const channel = new BroadcastChannel(CHANNEL);
    try {
        return await new Promise((resolve) => {
            channel.onmessage = ({ data }) => data?.active === id && resolve(true);
            channel.postMessage({ asksFor: id });
            setTimeout(() => resolve(false), OTHER_TABS_TIME);
        });
    } finally {
        channel.close();
    }
}

/**
 * @param {string} action What the server should do
 * @param {string} id ID of the request
 * @returns {Promise<Response>} Response
 */
const askServer = (action, id) => fetch(`/api/resumable/${action}`, { method: 'POST', headers: getRequestHeaders(), cache: 'no-store', body: JSON.stringify({ id }) });

/**
 * Looks for an answer that nobody waits for.
 * @param {string} id ID of the request
 * @returns {Promise<boolean>} Whether the server has it. If it never will again, the note goes away.
 */
async function isAnswerWaiting(id) {
    if (await isActiveElsewhere(id)) return false;
    const response = await askServer('status', id);
    const isGone = response.status === 404 || (response.ok && !(await response.json()).known);
    if (isGone) forget(id);
    return response.ok && !isGone;
}

/** @param {{id: string}} note What isn't wanted any longer */
async function drop(note) {
    forget(note.id);
    await askServer('release', note.id);
}

const isOpen = (/** @type {{chatId: string, owner: string}} */ note) => note.chatId === getCurrentChatId() && note.owner === getOwner();

/**
 * @param {ChatMessage} message Message
 * @param {PendingReply} note Reply
 * @returns {boolean} Whether the message was there, or at least begun, when the reply was requested
 */
const isOlder = (message, note) => {
    const started = new Date(message.gen_started ?? NaN).getTime() || timestampToMoment(message.send_date).valueOf();
    return started <= note.date;
};

/**
 * Compares the open chat, as it was saved, with the chat the reply was requested for.
 * @param {PendingReply} note Reply
 * @returns {boolean} Whether the reply still belongs at the end of the chat
 */
function isStillWanted(note) {
    if (!chat.length || getAnchor(note.length, note.kind) !== note.anchor) return false;
    if (note.kind === 'swipe') {
        const message = chat.at(-1);
        const swipes = message.swipes?.length ?? 1;
        return chat.length === note.length && !message.is_user && (swipes === note.swipeId || isSwipeBegun(note));
    }
    if (note.kind === 'continue') return chat.length === note.length;
    // What may follow is the reply that gets regenerated, or the beginning of this one if the chat was saved meanwhile.
    // Anything newer means that the chat went on.
    return chat.slice(note.length).every(message => !message.is_user && isOlder(message, note));
}

/**
 * @param {PendingReply} note Reply
 * @returns {boolean} Whether the chat was saved with the beginning of the swipe
 */
function isSwipeBegun(note) {
    const message = chat.at(-1);
    return message.swipe_id === note.swipeId && message.swipes?.length === note.swipeId + 1 && isOlder(message, note);
}

/**
 * Generates the reply again as it was generated before. The request picks up the kept answer.
 * @param {PendingReply} note Reply
 */
async function generateFrom(note) {
    if (note.kind === 'swipe') {
        if (isSwipeBegun(note)) {
            const message = chat.at(-1);
            syncSwipeToMes(chat.length - 1, note.swipeId - 1);
            message.swipe_id = note.swipeId - 1;
            message.swipes.length = note.swipeId;
            if (message.swipe_info) message.swipe_info.length = Math.min(message.swipe_info.length, note.swipeId);
        }
        await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SLASH_COMMAND, forceMesId: chat.length - 1, forceSwipeId: note.swipeId });
        return;
    }
    while (chat.length > note.length) await deleteLastMessage();
    // As a follow-up, it leaves the text in the chat box alone
    const options = { automatic_trigger: true, depth: 1 };
    if (selected_group) options.force_chid = characters.findIndex(character => character.avatar === note.speaker);
    await Generate(note.kind === 'continue' ? 'continue' : 'normal', options);
}

/** Brings back the reply that the open chat still waits for, if there is one. */
async function recoverReply() {
    const isReady = () => getCurrentChatId() && online_status !== 'no_connection' && !isGenerating();
    if (isRecovering || !isReady()) return;
    const note = Object.values(readNotes()).filter(x => !x.data && isOpen(x) && !active.has(x.id)).sort((a, b) => b.date - a.date)[0];
    if (!note) return;

    isRecovering = true;
    try {
        if (!await isAnswerWaiting(note.id) || !isReady() || !isOpen(note)) return;

        const hasSpeaker = characters.some(character => character.avatar === note.speaker);
        if (!hasSpeaker || !isStillWanted(note)) {
            console.info('The chat went on without a reply that was interrupted. Dropping the reply.', note);
            await drop(note);
            return;
        }
        if (note.format !== getFormat()) {
            toastr.info(t`A reply in this chat was interrupted. To get it, go back to the API it was generated with and open the chat again.`, t`Interrupted reply`, { preventDuplicates: true });
            return;
        }

        console.info('Bringing back a reply that was interrupted', note);
        resuming = note;
        await generateFrom(note);
    } catch (error) {
        console.error('Could not bring back an interrupted reply', error);
    } finally {
        resuming = null;
        isRecovering = false;
    }
}

/**
 * Brings back something besides a reply. Unlike replies, several can be on their way at once, and the API isn't needed.
 * @param {PendingExtra} note What to bring back
 */
async function recoverExtra(note) {
    if (active.has(note.id) || starting.has(note.id)) return;
    starting.add(note.id);
    try {
        if (!await isAnswerWaiting(note.id) || !isOpen(note)) return;
        console.info('Bringing back something that was interrupted', note);
        if (await recoveries.get(note.kind)(note) === false) await drop(note);
    } catch (error) {
        console.error('Could not bring back what was interrupted', note, error);
    } finally {
        starting.delete(note.id);
    }
}

function recoverAll() {
    recoverReply();
    if (!getCurrentChatId()) return;
    Object.values(readNotes()).filter(note => note.data && recoveries.has(note.kind) && isOpen(note)).forEach(recoverExtra);
}

// Both the chat and the API have to be there, in either order. Opening a chat doesn't wait for this.
const recoverSoon = () => { setTimeout(recoverAll, 200); };

/**
 * Says how to bring back what trackPending noted, once its chat is open again and the server still has the answer.
 * @param {string} kind What it is
 * @param {(note: PendingExtra) => Promise<boolean|void>} recover Does the same as the first time, but calls trackPending with the note. False if the chat has no place for it any longer.
 */
export function registerRecovery(kind, recover) {
    recoveries.set(kind, recover);
    recoverSoon();
}

export function initReplyRecovery() {
    if (typeof BroadcastChannel === 'function') {
        const channel = new BroadcastChannel(CHANNEL);
        channel.onmessage = ({ data }) => active.has(data?.asksFor) && channel.postMessage({ active: data.asksFor });
    }
    changeNotes(notes => {
        for (const note of Object.values(notes)) if (Date.now() - note.date > MAX_AGE) delete notes[note.id];
    });
    eventSource.on(event_types.CHAT_CHANGED, recoverSoon);
    eventSource.on(event_types.ONLINE_STATUS_CHANGED, recoverSoon);
}
