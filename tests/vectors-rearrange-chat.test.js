import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const setExtensionPrompt = jest.fn();
const extensionSettings = {
    vectors: {
        enabled_chats: true,
        enabled_files: false,
        enabled_world_info: false,
        source: 'transformers',
        insert: 2,
        protect: 3,
        query: 1,
        template: 'Past events:\n{{text}}',
        position: 0,
        depth: 2,
        include_wi: false,
        score_threshold: 0.25,
    },
};

const chain = jest.fn(function () { return this; });
const jqueryElement = { append: chain, find: chain, hide: chain, on: chain, prop: chain, show: chain, toggle: chain, toggleClass: chain, trigger: chain, val: chain };

let toggleRetrieval;
let output;
let currentChat;
let currentId;
const events = new Map();
const checkbox = {
    checked: false,
    prop: () => checkbox.checked,
    on: (_, handler) => {
        toggleRetrieval = checked => {
            checkbox.checked = checked;
            handler.call(checkbox);
        };
    },
};
const view = { prop: chain, text: text => { output = text; } };
global.$ = jest.fn(selector => {
    if (selector === '#vectors_show_retrieval' || selector === checkbox) return checkbox;
    if (selector === '#vectors_last_retrieval') return view;
    return jqueryElement;
});
global.toastr = { error: jest.fn(), info: jest.fn(), success: jest.fn(), warning: jest.fn() };
const fetchMock = jest.fn();
global.fetch = fetchMock;

const simpleHash = (str) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    return hash;
};

jest.unstable_mockModule('../public/script.js', () => ({
    eventSource: { on: (event, handler) => {
        if (!events.has(event)) events.set(event, []);
        events.get(event).push(handler);
    }, emit: jest.fn() },
    event_types: { CHAT_CHANGED: 'chat', MESSAGE_EDITED: 'edit', MESSAGE_DELETED: 'delete', MESSAGE_SWIPED: 'swipe' },
    extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },
    extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
    getCurrentChatId: jest.fn(() => currentId),
    getRequestHeaders: jest.fn(() => ({ 'Content-Type': 'application/json' })),
    is_send_press: false,
    saveSettingsDebounced: jest.fn(),
    setExtensionPrompt,
    substituteParams: jest.fn((str) => str),
    generateRaw: jest.fn(),
    substituteParamsExtended: jest.fn((template, params) => template.replace('{{text}}', params.text)),
}));
jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
    ModuleWorkerWrapper: class { constructor(fn) { this.update = fn; } },
    extension_settings: extensionSettings,
    getContext: jest.fn(() => ({ chat: currentChat })),
    modules: [],
    renderExtensionTemplateAsync: jest.fn(async () => ''),
    doExtrasFetch: jest.fn(),
    getApiUrl: jest.fn(() => ''),
    openThirdPartyExtensionMenu: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ collapseNewlines: jest.fn((str) => str), registerDebugFunction: jest.fn() }));
jest.unstable_mockModule('../public/scripts/secrets.js', () => ({ SECRET_KEYS: {}, secret_state: {} }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((result, string, i) => result + string + (values[i] ?? ''), ''),
    translate: (text) => text,
}));
jest.unstable_mockModule('../public/scripts/chats.js', () => ({ getDataBankAttachments: jest.fn(() => []), getDataBankAttachmentsForSource: jest.fn(() => []), getFileAttachment: jest.fn(async () => '') }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    debounce: jest.fn(() => jest.fn()),
    getStringHash: jest.fn(simpleHash),
    waitUntilCondition: jest.fn(),
    onlyUnique: (value, index, array) => array.indexOf(value) === index,
    splitRecursive: jest.fn((str) => [str]),
    trimToStartSentence: jest.fn((str) => str),
    trimToEndSentence: jest.fn((str) => str),
    escapeHtml: jest.fn((str) => str),
    isTrueBoolean: jest.fn((val) => val === 'true'),
}));
jest.unstable_mockModule('../public/scripts/constants.js', () => ({ debounce_timeout: { relaxed: 0 } }));
jest.unstable_mockModule('../public/scripts/world-info.js', () => ({ getSortedEntries: jest.fn(async () => []) }));
jest.unstable_mockModule('../public/scripts/textgen-settings.js', () => ({ textgen_types: {}, textgenerationwebui_settings: {} }));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandParser.js', () => ({ SlashCommandParser: { addCommandObject: jest.fn() } }));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommand.js', () => ({ SlashCommand: { fromProps: jest.fn((props) => props) } }));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandArgument.js', () => ({
    ARGUMENT_TYPE: { BOOLEAN: 'boolean', NUMBER: 'number', STRING: 'string' },
    SlashCommandArgument: class { static fromProps(props) { return props; } },
    SlashCommandNamedArgument: class { static fromProps(props) { return props; } },
}));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandEnumValue.js', () => ({ SlashCommandEnumValue: class {}, enumTypes: {} }));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', () => ({ commonEnumProviders: { boolean: () => () => [] } }));
jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandReturnHelper.js', () => ({ slashCommandReturnHelper: { doReturn: jest.fn(), enumList: () => [] } }));
jest.unstable_mockModule('../public/scripts/extensions/shared.js', () => ({ generateWebLlmChatPrompt: jest.fn(), isWebLlmSupported: jest.fn(() => false) }));
jest.unstable_mockModule('../public/scripts/extensions/vectors/webllm.js', () => ({ WebLlmVectorProvider: class {} }));
jest.unstable_mockModule('../public/scripts/reasoning.js', () => ({ removeReasoningFromString: jest.fn((str) => str) }));
jest.unstable_mockModule('../public/scripts/openai.js', () => ({ oai_settings: {} }));

function makeChat() {
    return [
        { name: 'User', mes: 'Old memory A' },
        { name: 'Assistant', mes: 'Old memory B' },
        { name: 'User', mes: 'Old memory C' },
        { name: 'Assistant', mes: 'Recent 1' },
        { name: 'User', mes: 'Recent 2' },
        { name: 'Assistant', mes: 'Recent 3' },
    ];
}

function mockQueryHashes(rankedMessages) {
    const rankedHashes = rankedMessages.map(simpleHash);
    global.fetch.mockImplementation(async (_url, options) => {
        const { topK } = JSON.parse(options.body);
        return {
            ok: true,
            json: async () => ({ hashes: rankedHashes.slice(0, topK), metadata: [] }),
        };
    });
}

beforeAll(async () => {
    const { init } = await import('../public/scripts/extensions/vectors/index.js');
    await init();
});

beforeEach(() => {
    currentId = 'test-chat-id';
    currentChat = makeChat().map(message => ({ ...message, extra: {} }));
    toggleRetrieval(false);
    setExtensionPrompt.mockClear();
    fetchMock.mockReset();
    global.toastr.error.mockClear();
});

describe('vectors rearrangeChat with Retain# (settings.protect)', () => {
    test('requests enough candidates to inject insert# non-retained messages when top matches are retained', async () => {
        const chat = makeChat();
        mockQueryHashes(['Recent 3', 'Recent 2', 'Recent 1', 'Old memory B', 'Old memory A']);

        await global.vectors_rearrangeChat(chat, 4096, () => {}, 'normal');

        expect(global.toastr.error).not.toHaveBeenCalled();
        expect(JSON.parse(global.fetch.mock.calls[0][1].body).topK).toBe(5);
        const finalPromptCall = setExtensionPrompt.mock.calls.at(-1);
        expect(finalPromptCall[0]).toBe('3_vectors');
        expect(finalPromptCall[1]).toBe('Past events:\nUser: Old memory A\n\nAssistant: Old memory B');
        expect(chat.map(m => m.mes)).toEqual(['Old memory C', 'Recent 1', 'Recent 2', 'Recent 3']);
    });

    test('trims non-retained matches back to settings.insert keeping the most relevant ones', async () => {
        const chat = makeChat();
        mockQueryHashes(['Old memory C', 'Old memory A', 'Old memory B', 'Recent 3', 'Recent 2']);

        await global.vectors_rearrangeChat(chat, 4096, () => {}, 'normal');

        expect(global.toastr.error).not.toHaveBeenCalled();
        const finalPromptCall = setExtensionPrompt.mock.calls.at(-1);
        expect(finalPromptCall[0]).toBe('3_vectors');
        expect(finalPromptCall[1]).toBe('Past events:\nUser: Old memory A\n\nUser: Old memory C');
        expect(chat.map(m => m.mes)).toEqual(['Old memory B', 'Recent 1', 'Recent 2', 'Recent 3']);
    });
});

async function retrieve() {
    const chat = currentChat.map(message => ({ ...message }));
    await global.vectors_rearrangeChat(chat, 4096, () => {}, 'normal');
    return chat;
}

function delayQuery() {
    let resume;
    const started = new Promise(resolve => {
        fetchMock.mockImplementationOnce(() => new Promise(finish => {
            resume = () => finish({ ok: true, json: async () => ({ hashes: [simpleHash('Old memory B')] }) });
            resolve();
        }));
    });
    const pending = retrieve();
    return { started, finish: () => { resume(); return pending; } };
}

describe('Last chat retrieval', () => {
    test('preserves the request, prompt and chat and shows only ranked references', async () => {
        mockQueryHashes(['Recent 1', 'Old memory C', 'Old memory A', 'Old memory B']);
        const control = await retrieve();
        const prompts = setExtensionPrompt.mock.calls.slice();
        expect(output).toBe('');
        setExtensionPrompt.mockClear();
        toggleRetrieval(true);
        expect(await retrieve()).toEqual(control);
        expect(setExtensionPrompt.mock.calls).toEqual(prompts);
        expect(global.fetch).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[1]).toEqual(fetchMock.mock.calls[0]);
        expect(global.toastr.error).not.toHaveBeenCalled();
        expect(output.split('\n')).toEqual([
            'Retain 3 · Insert 2 · Matches 4',
            'Score threshold 0.25',
            'Rank 1 · Message #3 · In recent context',
            'Rank 2 · Message #2 · Inserted',
            'Rank 3 · Message #0 · Inserted',
            'Rank 4 · Message #1 · Over insertion limit',
        ]);
        toggleRetrieval(false);
        expect(output).toBe('');
    });

    test('distinguishes repeated hits from duplicate messages and checks Retain first', async () => {
        toggleRetrieval(true);
        currentChat[1].mes = currentChat[3].mes = currentChat[0].mes;
        mockQueryHashes(['Old memory A', 'Old memory A', 'missing']);
        await retrieve();
        expect(output).toContain('Message #0 · Inserted');
        expect(output).toContain('Message #1 · Duplicate message');
        expect(output).toContain('Message #3 · In recent context');
        expect(output).toContain('Rank 2 · Duplicate match');
        expect(output).toContain('Rank 3 · No matching message');
        mockQueryHashes([]);
        await retrieve();
        expect(output).toContain('Matches 0');
        expect(output).not.toContain('Message #');
    });

    test('uses full chat IDs for repeated legacy messages after a hidden message', async () => {
        toggleRetrieval(true);
        currentChat[0].is_system = true;
        currentChat[1].mes = currentChat[2].mes = 'Repeated';
        delete currentChat[1].extra;
        delete currentChat[2].extra;
        const chat = currentChat.slice(1).map((message, index) => ({ ...message, original_mes: message.mes, index }));
        mockQueryHashes(['Repeated']);
        await global.vectors_rearrangeChat(chat, 4096, () => {}, 'normal');
        expect(output.split('\n').slice(2)).toEqual([
            'Rank 1 · Message #1 · Inserted',
            'Rank 1 · Message #2 · Duplicate message',
        ]);
    });

    test('matches protected messages by saved text before reasoning was prefixed', async () => {
        toggleRetrieval(true);
        const chat = currentChat.map((message, index) => ({ ...message, original_mes: message.mes, index }));
        chat[3].mes = '<think>Private reasoning</think>\nRecent 1';
        mockQueryHashes(['Recent 1']);
        await global.vectors_rearrangeChat(chat, 4096, () => {}, 'normal');
        expect(output.split('\n').slice(2)).toEqual(['Rank 1 · Message #3 · In recent context']);
        expect(chat).toHaveLength(currentChat.length);
        expect(chat[3].mes).toContain('Private reasoning');
    });

    test('a late response cannot replace a newer result', async () => {
        toggleRetrieval(true);
        const slow = delayQuery();
        await slow.started;
        mockQueryHashes(['Old memory A']);
        await retrieve();
        const latest = output;
        expect(latest).toContain('Message #0 · Inserted');
        await slow.finish();
        expect(output).toBe(latest);
    });

    for (const event of ['chat', 'edit', 'swipe', 'delete']) {
        test(`${event} clears the result and invalidates pending requests`, async () => {
            toggleRetrieval(true);
            mockQueryHashes(['Old memory C']);
            await retrieve();
            expect(output).toContain('Message #2 · Inserted');
            const slow = delayQuery();
            await slow.started;
            for (const handler of events.get(event)) handler();
            expect(output).toBe('No chat retrieval yet');
            await slow.finish();
            expect(output).toBe('No chat retrieval yet');
        });
    }

    test('checks chat identity even before the change event', async () => {
        toggleRetrieval(true);
        const slow = delayQuery();
        await slow.started;
        currentId = 'another-chat';
        await slow.finish();
        expect(output).toBe('No chat retrieval yet');
    });

    test('toggling the view off and on discards in-flight results', async () => {
        toggleRetrieval(true);
        const slow = delayQuery();
        await slow.started;
        toggleRetrieval(false);
        toggleRetrieval(true);
        await slow.finish();
        expect(output).toBe('No chat retrieval yet');
        expect(global.toastr.error).not.toHaveBeenCalled();
    });
});
