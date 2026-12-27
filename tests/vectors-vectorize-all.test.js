import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { SimpleMutex } from '../public/scripts/util/SimpleMutex.js';

const state = { chat: [], chatId: '', stored: new Set(), release: null, gate: null, handlers: {}, props: {}, percent: [], visible: false };

// A jQuery stand-in that records handlers, checkbox values and the progress display
const element = (selector) => new Proxy({}, {
    get: (_, method) => (...args) => {
        if (method === 'on') state.handlers[selector] = args[1];
        if (method === 'prop' && args.length === 1) return state.props[selector];
        if (method === 'prop') state.props[selector] = args[1];
        if (method === 'text' && selector === '#vectorize_progress_percent') state.percent.push(String(args[0]));
        if (selector === '#vectorize_progress' && (method === 'show' || method === 'hide')) state.visible = method === 'show';
        return element(selector);
    },
});
global.$ = (selector) => element(selector);
global.toastr = { error: jest.fn(), info: jest.fn(), success: jest.fn(), warning: jest.fn() };
global.fetch = jest.fn(async (url, options) => {
    const { items } = JSON.parse(options.body);
    if (url === '/api/vector/insert') {
        await state.gate;
        items.forEach(item => state.stored.add(item.hash));
    }
    return { ok: true, json: async () => url === '/api/vector/list' ? [...state.stored] : {} };
});

const mock = (path, exports) => jest.unstable_mockModule(`../public/scripts/${path}`, () => exports);
jest.unstable_mockModule('../public/script.js', () => ({
    eventSource: { on: (name, handler) => { state.handlers[name] = handler; }, emit: jest.fn() },
    event_types: { MESSAGE_RECEIVED: 'message_received' },
    extension_prompt_types: {}, extension_prompt_roles: {}, is_send_press: false,
    getCurrentChatId: () => state.chatId, getRequestHeaders: () => ({}), substituteParams: (text) => text,
    saveSettingsDebounced: jest.fn(), setExtensionPrompt: null, generateRaw: null, substituteParamsExtended: null,
}));
mock('extensions.js', {
    ModuleWorkerWrapper: SimpleMutex,
    extension_settings: { vectors: { enabled_chats: true, source: 'transformers' } },
    getContext: () => ({ chat: state.chat }),
    modules: [], renderExtensionTemplateAsync: async () => '', doExtrasFetch: null, getApiUrl: null, openThirdPartyExtensionMenu: null,
});
mock('utils.js', {
    debounce: (fn) => fn,
    getStringHash: (text) => text,
    splitRecursive: (text) => [text],
    waitUntilCondition: (condition, timeout) => new Promise((resolve, reject) => {
        const poll = setInterval(() => condition() && (clearInterval(poll), clearTimeout(limit), resolve()), 100);
        const limit = setTimeout(() => (clearInterval(poll), reject(new Error('timeout'))), timeout);
    }),
    onlyUnique: jest.fn(), trimToStartSentence: jest.fn(), trimToEndSentence: jest.fn(), escapeHtml: jest.fn(), isTrueBoolean: jest.fn(),
});
mock('power-user.js', { collapseNewlines: jest.fn(), registerDebugFunction: jest.fn() });
mock('secrets.js', { SECRET_KEYS: {}, secret_state: {} });
mock('i18n.js', { t: (strings) => strings.join(''), translate: (text) => text });
mock('chats.js', { getDataBankAttachments: () => [], getDataBankAttachmentsForSource: () => [], getFileAttachment: jest.fn() });
mock('constants.js', { debounce_timeout: {} });
mock('world-info.js', { getSortedEntries: jest.fn() });
mock('textgen-settings.js', { textgen_types: {}, textgenerationwebui_settings: {} });
mock('slash-commands/SlashCommandParser.js', { SlashCommandParser: { addCommandObject: jest.fn() } });
mock('slash-commands/SlashCommand.js', { SlashCommand: { fromProps: jest.fn() } });
const Argument = class { static fromProps() {} };
mock('slash-commands/SlashCommandArgument.js', { ARGUMENT_TYPE: {}, SlashCommandArgument: Argument, SlashCommandNamedArgument: Argument });
mock('slash-commands/SlashCommandEnumValue.js', { SlashCommandEnumValue: class {}, enumTypes: {} });
mock('slash-commands/SlashCommandCommonEnumsProvider.js', { commonEnumProviders: { boolean: () => jest.fn() } });
mock('slash-commands/SlashCommandReturnHelper.js', { slashCommandReturnHelper: { enumList: () => [] } });
mock('extensions/shared.js', { generateWebLlmChatPrompt: jest.fn(), isWebLlmSupported: () => false });
mock('extensions/vectors/webllm.js', { WebLlmVectorProvider: class {} });
mock('reasoning.js', { removeReasoningFromString: jest.fn() });
mock('openai.js', { oai_settings: {} });

const tick = (ms) => jest.advanceTimersByTimeAsync(ms);
const clickVectorizeAll = () => state.handlers['#vectors_vectorize_all']();
const holdInserts = () => { state.gate = new Promise(resolve => { state.release = resolve; }); };

async function clickDuringBackgroundSync() {
    holdInserts();
    state.handlers.message_received();
    await tick(200);
    const run = clickVectorizeAll();
    await tick(3000);
    return { run }; // wrapped so that awaiting this helper does not await the run
}

beforeAll(async () => {
    const { init } = await import('../public/scripts/extensions/vectors/index.js');
    await init();
});

const setVectorization = (enabled) => {
    state.props['#vectors_enabled_chats'] = enabled; // the settings checkbox and its handler
    state.handlers['#vectors_enabled_chats']();
};

beforeEach(() => {
    setVectorization(true);
    fetch.mockClear();
    jest.useFakeTimers();
    const chat = Array.from({ length: 8 }, (_, i) => ({ mes: `message ${i}` }));
    Object.assign(state, { chat, chatId: expect.getState().currentTestName, stored: new Set(), gate: null, percent: [], visible: false });
});

// Let every pending synchronization finish so no lock leaks into the next test
afterEach(async () => {
    state.release?.();
    await tick(30000);
    jest.useRealTimers();
});

test('waits for a background sync and then vectorizes every message', async () => {
    const { run } = await clickDuringBackgroundSync();
    expect(state.visible).toBe(true);
    expect(state.percent).not.toContain('100');
    state.release();
    await tick(5000);
    await run;
    expect(state.stored.size).toBe(8);
    expect(state.percent.at(-1)).toBe('100');
    expect(state.visible).toBe(false);
});

test('ignores a second click while a run is active, and accepts one afterwards', async () => {
    holdInserts();
    const first = clickVectorizeAll();
    await tick(200);
    clickVectorizeAll();
    await tick(3000);
    expect(state.visible).toBe(true);
    expect(state.percent).toEqual(['0']);
    state.release();
    await tick(5000);
    await first;
    state.chat.push({ mes: 'added later' });
    const next = clickVectorizeAll();
    await tick(2000);
    await next;
    expect(state.stored.size).toBe(9);
});

for (const freed of [false, true]) for (const [name, interrupt] of [
    ['the chat changes', () => { state.chatId = 'another chat'; }],
    ['chat vectorization is turned off', () => setVectorization(false)],
]) {
    test(`stops without indexing more when ${name} (lock freed: ${freed})`, async () => {
        await clickDuringBackgroundSync();
        interrupt();
        if (freed) state.release();
        await tick(2000);
        expect(state.visible).toBe(false);
        expect(state.percent).not.toContain('100');
        const writes = fetch.mock.calls.map(([url]) => url).filter(url => url !== '/api/vector/list');
        expect(writes).toEqual(['/api/vector/insert']); // the background sync's own
    });
}

test('finishes in one pass when everything is already vectorized', async () => {
    state.chat.forEach(message => state.stored.add(message.mes));
    const run = clickVectorizeAll();
    await tick(200);
    await run;
    expect(state.percent).toEqual(['0', '100']);
    expect(state.visible).toBe(false);
});
