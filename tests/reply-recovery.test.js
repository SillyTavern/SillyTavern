import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const HOUR = 60 * 60 * 1000;
const script = {
    characters: [{ avatar: 'ana.png' }, { avatar: 'ben.png' }],
    chat: [],
    this_chid: 0,
    main_api: 'openai',
    online_status: 'Valid',
    chatId: 'Ana - 1',
    generating: false,
};
const groups = { selected_group: null };
const oai_settings = { chat_completion_source: 'custom' };
const Generate = jest.fn();
const swipe = jest.fn();
const trackRequest = jest.fn();
const emit = jest.fn();
const handlers = {};

jest.unstable_mockModule('../public/script.js', () => ({
    get characters() { return script.characters; },
    get chat() { return script.chat; },
    get this_chid() { return script.this_chid; },
    get main_api() { return script.main_api; },
    get online_status() { return script.online_status; },
    getCurrentChatId: () => script.chatId,
    getRequestHeaders: () => ({}),
    isGenerating: () => script.generating,
    isStreamingEnabled: () => true,
    deleteLastMessage: async () => { script.chat.pop(); },
    syncSwipeToMes: (index, swipeId) => { script.chat[index].mes = script.chat[index].swipes[swipeId]; },
    Generate,
    swipe,
}));
jest.unstable_mockModule('../public/scripts/constants.js', () => ({ SWIPE_DIRECTION: { RIGHT: 'right' }, SWIPE_SOURCE: { SLASH_COMMAND: 'slash_command' } }));
jest.unstable_mockModule('../public/scripts/events.js', () => ({
    event_types: { CHAT_CHANGED: 'chat', ONLINE_STATUS_CHANGED: 'online', PENDING_REPLIES_CHANGED: 'pending' },
    eventSource: { on: (type, handler) => { handlers[type] = handler; }, emit },
}));
jest.unstable_mockModule('../public/scripts/group-chats.js', () => ({ get selected_group() { return groups.selected_group; } }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: (strings) => strings.join('') }));
jest.unstable_mockModule('../public/scripts/openai.js', () => ({ oai_settings }));
jest.unstable_mockModule('../public/scripts/resumable-fetch.js', () => ({ trackRequest }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    getStringHash: (text) => [...text].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) | 0, 7),
    timestampToMoment: (date) => ({ valueOf: () => Date.parse(date) }),
}));

let trackReply;
let getPendingReplies;
let trackPending;
let registerRecovery;

/** Loads SillyTavern afresh. The stand-ins above pass on the state as it is now. */
async function openPage() {
    jest.resetModules();
    const module = await import('../public/scripts/reply-recovery.js');
    ({ trackReply, getPendingReplies, trackPending, registerRecovery } = module);
    module.initReplyRecovery();
}

/** Delivers messages to the other channels, as if they were in other tabs. */
class TestChannel {
    static open = new Set();
    constructor() { TestChannel.open.add(this); }
    close() { TestChannel.open.delete(this); }
    postMessage(data) {
        for (const channel of TestChannel.open) if (channel !== this) setTimeout(() => channel.onmessage?.({ data }), 1);
    }
}

const store = new Map();
const notes = () => JSON.parse(store.get('PendingReplies') ?? '{}');
const at = (offset) => new Date(Date.now() + offset).toISOString();
const user = (mes) => ({ is_user: true, mes, send_date: at(-HOUR) });
const reply = (mes, offset = -HOUR, more = {}) => ({ is_user: false, mes, send_date: at(offset), gen_started: at(offset), ...more });
let serverRequests;
let serverKnows;

/** Requests a reply like SillyTavern does, then loses the page, so nobody waits for the reply any longer. */
async function requestAndVanish(type, id = 'request-1') {
    await openPage();
    trackReply(type, new AbortController().signal);
    const tracker = trackRequest.mock.lastCall[1];
    tracker.onSend(id);
    tracker.onEnd(id, false);
}

/** Opens the chat in a new page. */
async function openChat() {
    await openPage();
    handlers.chat();
    await jest.advanceTimersByTimeAsync(1000);
}

beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    jest.clearAllMocks();
    jest.spyOn(console, 'info').mockImplementation(() => { });
    store.clear();
    global.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) };
    TestChannel.open.clear();
    global.BroadcastChannel = TestChannel;
    global.toastr = { info: jest.fn() };
    serverRequests = [];
    serverKnows = true;
    global.fetch = jest.fn(async (url) => {
        serverRequests.push(url.split('/').pop());
        return Response.json({ known: serverKnows });
    });
    Object.assign(script, { chat: [reply('Hi'), user('Hello')], this_chid: 0, online_status: 'Valid', chatId: 'Ana - 1', generating: false });
    groups.selected_group = null;
    oai_settings.chat_completion_source = 'custom';
    await openPage();
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('replies whose page is gone', () => {
    test('a reply is noted while it is written, and only then', () => {
        trackReply('normal', new AbortController().signal);
        const tracker = trackRequest.mock.lastCall[1];
        expect(notes()).toEqual({});
        tracker.onSend('request-1');
        expect(notes()['request-1']).toMatchObject({ chatId: 'Ana - 1', owner: 'ana.png', kind: 'reply', length: 2 });
        tracker.onEnd('request-1', true);
        expect(notes()).toEqual({});
    });

    test('tells which replies the page waits for', async () => {
        groups.selected_group = 'group-1';
        script.this_chid = 1;
        await openPage();
        trackReply('normal', new AbortController().signal);
        const tracker = trackRequest.mock.lastCall[1];
        expect(getPendingReplies()).toEqual([]);

        tracker.onSend('request-1');
        const pending = [{ id: 'request-1', chatId: 'Ana - 1', groupId: 'group-1', avatar: 'ben.png', kind: 'reply', date: expect.any(Number) }];
        expect(getPendingReplies()).toEqual(pending);
        expect(emit.mock.lastCall).toEqual(['pending', pending]);

        tracker.onEnd('request-1', true);
        expect(getPendingReplies()).toEqual([]);
        expect(emit.mock.lastCall).toEqual(['pending', []]);
    });

    test('requests that write nothing into the chat are not noted', () => {
        trackReply('quiet', new AbortController().signal);
        trackReply('impersonate', new AbortController().signal);
        expect(trackRequest).not.toHaveBeenCalled();
    });

    test('opening the chat generates from the kept answer, without touching the chat box', async () => {
        await requestAndVanish(undefined);
        let resumeId;
        Generate.mockImplementationOnce(async () => {
            trackReply('quiet', new AbortController().signal);
            trackReply('normal', new AbortController().signal);
            resumeId = trackRequest.mock.lastCall[1].resumeId;
        });
        await openChat();
        expect(Generate).toHaveBeenCalledWith('normal', { automatic_trigger: true, depth: 1 });
        expect(resumeId).toBe('request-1');
    });

    test('waits until the API is connected', async () => {
        await requestAndVanish('normal');
        script.online_status = 'no_connection';
        await openChat();
        expect(Generate).not.toHaveBeenCalled();
        script.online_status = 'Valid';
        await openPage();
        handlers.online();
        await jest.advanceTimersByTimeAsync(1000);
        expect(Generate).toHaveBeenCalledTimes(1);
    });

    test('a regenerated reply replaces the old one that is still saved', async () => {
        await requestAndVanish('regenerate');
        script.chat.push(reply('Old reply'));
        await openChat();
        expect(script.chat).toHaveLength(2);
        expect(Generate).toHaveBeenCalledTimes(1);
    });

    test('replaces the beginning of the reply if the chat was saved with it', async () => {
        await requestAndVanish('normal');
        script.chat.push(reply('Once upon', 5000, { gen_started: at(-1000) }));
        await openChat();
        expect(script.chat).toHaveLength(2);
        expect(Generate).toHaveBeenCalledTimes(1);
    });

    test('drops the reply when the chat went on', async () => {
        for (const message of [user('Never mind'), reply('Another reply', 5000)]) {
            await requestAndVanish('normal');
            script.chat = [...script.chat.slice(0, 2), message];
            serverRequests = [];
            await openChat();
            expect(Generate).not.toHaveBeenCalled();
            expect(script.chat).toHaveLength(3);
            expect(notes()).toEqual({});
            expect(serverRequests).toEqual(['status', 'release']);
        }
    });

    test('drops the reply when the message before it was changed', async () => {
        await requestAndVanish('normal');
        script.chat[1].mes = 'Something else';
        await openChat();
        expect(Generate).not.toHaveBeenCalled();
        expect(notes()).toEqual({});
    });

    test('a swipe becomes a swipe again', async () => {
        script.chat = [user('Hello'), reply('', -HOUR, { swipes: ['One', 'Two'], swipe_id: 2 })];
        await requestAndVanish('swipe');
        Object.assign(script.chat[1], { mes: 'Two', swipe_id: 1 });
        await openChat();
        expect(swipe).toHaveBeenCalledWith(null, 'right', { source: 'slash_command', forceMesId: 1, forceSwipeId: 2 });
    });

    test('the beginning of a swipe is removed first', async () => {
        script.chat = [user('Hello'), reply('', -HOUR, { swipes: ['One', 'Two'], swipe_id: 2 })];
        await requestAndVanish('swipe');
        Object.assign(script.chat[1], { mes: 'Thr', swipes: ['One', 'Two', 'Thr'], swipe_info: [{}, {}, {}] });
        await openChat();
        expect(script.chat[1]).toMatchObject({ mes: 'Two', swipes: ['One', 'Two'], swipe_info: [{}, {}], swipe_id: 1 });
        expect(swipe).toHaveBeenCalledTimes(1);
    });

    test('in a group, the same member replies', async () => {
        groups.selected_group = 'group-1';
        script.this_chid = 1;
        await requestAndVanish('normal');
        script.this_chid = undefined;
        await openChat();
        expect(Generate).toHaveBeenCalledWith('normal', expect.objectContaining({ force_chid: 1 }));
    });

    test('another chat, or a reply the server no longer has, starts nothing', async () => {
        await requestAndVanish('normal');
        script.chatId = 'Ana - 2';
        await openChat();
        expect(serverRequests).toEqual([]);
        script.chatId = 'Ana - 1';
        serverKnows = false;
        await openChat();
        expect(Generate).not.toHaveBeenCalled();
        expect(notes()).toEqual({});
    });

    test('leaves the reply to another tab that still waits for it', async () => {
        trackReply('normal', new AbortController().signal);
        trackRequest.mock.lastCall[1].onSend('request-1');
        await openChat();
        expect(serverRequests).toEqual([]);
        expect(Generate).not.toHaveBeenCalled();
        expect(notes()).toHaveProperty('request-1');
    });

    test('with another API, the reply waits and the user hears about it', async () => {
        await requestAndVanish('normal');
        oai_settings.chat_completion_source = 'openai';
        await openChat();
        expect(Generate).not.toHaveBeenCalled();
        expect(global.toastr.info).toHaveBeenCalledTimes(1);
        expect(notes()).toHaveProperty('request-1');
    });

    test('notes of chats that nobody opened again go away', async () => {
        await requestAndVanish('normal');
        jest.advanceTimersByTime(25 * HOUR);
        await openPage();
        expect(notes()).toEqual({});
    });
});

describe('images and the like whose page is gone', () => {
    /** Requests an image, then loses the page, so nobody waits for the image any longer. */
    async function requestImageAndVanish(id = 'image-1') {
        await openPage();
        trackPending(new AbortController().signal, 'image', { prompt: 'a lighthouse' });
        const tracker = trackRequest.mock.lastCall[1];
        tracker.onSend(id);
        tracker.onEnd(id, false);
    }

    /** Opens the chat in a new page, where the extension starts later than the chat. */
    async function openChatWith(recover) {
        await openPage();
        handlers.chat();
        await jest.advanceTimersByTimeAsync(1000);
        registerRecovery('image', recover);
        await jest.advanceTimersByTimeAsync(1000);
    }

    test('an image is listed with the pending replies', () => {
        trackPending(new AbortController().signal, 'image', { prompt: 'a lighthouse' });
        trackRequest.mock.lastCall[1].onSend('image-1');
        expect(getPendingReplies()).toEqual([{ id: 'image-1', chatId: 'Ana - 1', groupId: null, avatar: 'ana.png', kind: 'image', date: expect.any(Number) }]);
    });

    test('opening the chat hands the note to its recovery, without an API and without generating a reply', async () => {
        await requestImageAndVanish();
        script.online_status = 'no_connection';
        const recover = jest.fn(async (note) => {
            trackPending(new AbortController().signal, 'image', note.data, note);
            const tracker = trackRequest.mock.lastCall[1];
            tracker.onSend(tracker.resumeId);
            tracker.onEnd(tracker.resumeId, true);
        });
        await openChatWith(recover);
        expect(recover).toHaveBeenCalledTimes(1);
        expect(recover.mock.lastCall[0]).toMatchObject({ id: 'image-1', data: { prompt: 'a lighthouse' } });
        expect(trackRequest.mock.lastCall[1].resumeId).toBe('image-1');
        expect(Generate).not.toHaveBeenCalled();
        expect(notes()).toEqual({});
    });

    test('a reply and several images come back side by side', async () => {
        await requestImageAndVanish('image-1');
        await requestImageAndVanish('image-2');
        await requestAndVanish('normal');
        const recover = jest.fn(() => new Promise(() => { }));
        await openChatWith(recover);
        handlers.chat();
        await jest.advanceTimersByTimeAsync(1000);
        expect(recover.mock.calls.map(([note]) => note.id).sort()).toEqual(['image-1', 'image-2']);
        expect(Generate).toHaveBeenCalled();
    });

    test('an image the chat has no place for is dropped, at the server too', async () => {
        await requestImageAndVanish();
        await openChatWith(async () => false);
        expect(serverRequests).toEqual(['status', 'release']);
        expect(notes()).toEqual({});
    });

    test('waits for the right chat, and goes away if the server has nothing', async () => {
        await requestImageAndVanish();
        const recover = jest.fn();
        script.chatId = 'Ana - 2';
        await openChatWith(recover);
        expect(serverRequests).toEqual([]);
        script.chatId = 'Ana - 1';
        serverKnows = false;
        await openChatWith(recover);
        expect(recover).not.toHaveBeenCalled();
        expect(notes()).toEqual({});
    });
});
