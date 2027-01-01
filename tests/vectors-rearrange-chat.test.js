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

global.$ = jest.fn(() => jqueryElement);
global.toastr = { error: jest.fn(), info: jest.fn(), success: jest.fn(), warning: jest.fn() };
global.fetch = jest.fn();

const simpleHash = (str) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    return hash;
};

jest.unstable_mockModule('../public/script.js', () => ({
    eventSource: { on: jest.fn(), emit: jest.fn() },
    event_types: {},
    extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },
    extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
    getCurrentChatId: jest.fn(() => 'test-chat-id'),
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
    getContext: jest.fn(() => ({ chat: [] })),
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
    debounce: jest.fn((fn) => fn),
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
    setExtensionPrompt.mockClear();
    global.fetch.mockReset();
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

    test('sends a long query text as an array of chunks', async () => {
        const { splitRecursive } = await import('../public/scripts/utils.js');
        splitRecursive.mockImplementation((input, length) => {
            const chunks = [];
            for (let i = 0; i < input.length; i += length) {
                chunks.push(input.slice(i, i + length));
            }
            return chunks;
        });

        try {
            const chat = makeChat();
            chat[chat.length - 1].mes = 'A'.repeat(1000);
            mockQueryHashes(['Recent 3']);

            await global.vectors_rearrangeChat(chat, 4096, () => {}, 'normal');

            expect(global.toastr.error).not.toHaveBeenCalled();
            const body = JSON.parse(global.fetch.mock.calls[0][1].body);
            expect(Array.isArray(body.searchText)).toBe(true);
            expect(body.searchText).toHaveLength(3);
            expect(body.searchText.every(chunk => chunk.length <= 400)).toBe(true);
            expect(body.searchText.join('')).toBe('A'.repeat(1000));
        } finally {
            splitRecursive.mockImplementation((str) => [str]);
        }
    });

    test('sends a short query text as a single string', async () => {
        const { splitRecursive } = await import('../public/scripts/utils.js');
        splitRecursive.mockImplementation((input, length) => {
            const chunks = [];
            for (let i = 0; i < input.length; i += length) {
                chunks.push(input.slice(i, i + length));
            }
            return chunks;
        });

        try {
            const chat = makeChat();
            mockQueryHashes(['Recent 3']);

            await global.vectors_rearrangeChat(chat, 4096, () => {}, 'normal');

            expect(global.toastr.error).not.toHaveBeenCalled();
            const body = JSON.parse(global.fetch.mock.calls[0][1].body);
            expect(body.searchText).toBe('Recent 3');
        } finally {
            splitRecursive.mockImplementation((str) => [str]);
        }
    });
});
