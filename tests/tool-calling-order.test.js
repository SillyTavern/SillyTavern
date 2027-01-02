import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const chat = [];
const addOneMessage = jest.fn();
const updateViewMessageIds = jest.fn();
const saveChatConditional = jest.fn(async () => { });
const emit = jest.fn(async () => { });

const fn = () => jest.fn();
const stub = (keys) => Object.fromEntries(keys.map((k) => [k, fn()]));

for (const [mod, exports] of [
    ['../public/lib.js', { DOMPurify: { sanitize: (x) => x } }],
    ['../public/script.js', {
        addOneMessage,
        chat,
        event_types: { TOOL_CALLS_PERFORMED: 'tool_calls_performed', TOOL_CALLS_RENDERED: 'tool_calls_rendered' },
        eventSource: { emit },
        getGeneratingApi: () => 'openai',
        getGeneratingModel: () => 'test-model',
        main_api: 'openai',
        saveChatConditional,
        system_avatar: 'img/sys.png',
        systemUserName: 'System',
        updateViewMessageIds,
    }],
    ['../public/scripts/openai.js', { chat_completion_sources: {}, custom_prompt_post_processing_types: {}, getChatCompletionModel: fn(), model_list: [], oai_settings: {} }],
    ['../public/scripts/popup.js', { Popup: { show: { text: fn() } } }],
    ['../public/scripts/slash-commands/SlashCommand.js', { SlashCommand: { fromProps: fn() } }],
    ['../public/scripts/slash-commands/SlashCommandArgument.js', { ARGUMENT_TYPE: {}, SlashCommandArgument: { fromProps: fn() }, SlashCommandNamedArgument: { fromProps: fn() } }],
    ['../public/scripts/slash-commands/SlashCommandClosure.js', { SlashCommandClosure: class { } }],
    ['../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', { enumIcons: {} }],
    ['../public/scripts/slash-commands/SlashCommandEnumValue.js', { enumTypes: {}, SlashCommandEnumValue: class { } }],
    ['../public/scripts/slash-commands/SlashCommandParser.js', { SlashCommandParser: { addCommandObject: fn() } }],
    ['../public/scripts/slash-commands/SlashCommandReturnHelper.js', { slashCommandReturnHelper: {} }],
    ['../public/scripts/utils.js', stub(['isTrueBoolean'])],
    ['../public/scripts/i18n.js', { t: (strings) => strings[0] }],
]) {
    jest.unstable_mockModule(mod, () => exports);
}

let ToolManager;
let querySelectorMock;

beforeAll(async () => {
    querySelectorMock = jest.fn(() => null);
    global.document = {
        querySelector: querySelectorMock,
        createElement: (tag) => ({
            tag,
            classList: { add: () => { } },
            children: [],
            textContent: '',
            append(...nodes) { this.children.push(...nodes); },
            get outerHTML() { return `<${tag}>${this.textContent}</${tag}>`; },
        }),
    };
    ({ ToolManager } = await import('../public/scripts/tool-calling.js'));
});

beforeEach(() => {
    chat.length = 0;
    addOneMessage.mockClear();
    updateViewMessageIds.mockClear();
    saveChatConditional.mockClear();
    emit.mockClear();
    querySelectorMock.mockReset();
    querySelectorMock.mockReturnValue(null);
});

const sampleInvocations = [
    { id: 'call_1', displayName: 'Generate Image', name: 'GenerateImage', parameters: '{"prompt":"cat"}', result: '/img/cat.png' },
];

describe('ToolManager.saveFunctionToolInvocations insertion order', () => {
    test('inserts tool invocations before messages added during tool execution', async () => {
        const userMessage = { is_user: true, mes: 'Generate a cat' };
        const generatedImageMessage = { is_user: false, mes: 'A cat', extra: { media: [{ url: '/img/cat.png' }] } };
        chat.push(userMessage, generatedImageMessage);
        querySelectorMock.mockReturnValue({});

        await ToolManager.saveFunctionToolInvocations(sampleInvocations, null, { insertAt: 1 });

        expect(chat).toHaveLength(3);
        expect(chat[0]).toBe(userMessage);
        expect(chat[1].extra.tool_invocations).toEqual(sampleInvocations);
        expect(chat[2]).toBe(generatedImageMessage);
        expect(addOneMessage).toHaveBeenCalledWith(chat[1], { insertBefore: 1, forceId: 1 });
        expect(updateViewMessageIds).toHaveBeenCalledTimes(1);
    });

    test('appends normally when no messages were added during tool execution', async () => {
        const userMessage = { is_user: true, mes: 'What time is it?' };
        chat.push(userMessage);

        await ToolManager.saveFunctionToolInvocations(sampleInvocations, null, { insertAt: 1 });

        expect(chat).toHaveLength(2);
        expect(chat[0]).toBe(userMessage);
        expect(chat[1].extra.tool_invocations).toEqual(sampleInvocations);
        expect(addOneMessage).toHaveBeenCalledWith(chat[1]);
        expect(updateViewMessageIds).not.toHaveBeenCalled();
    });

    test('falls back to appending in DOM when insertAt target element is not rendered', async () => {
        const userMessage = { is_user: true, mes: 'Generate a cat' };
        const generatedImageMessage = { is_user: false, mes: 'A cat', extra: { media: [{ url: '/img/cat.png' }] } };
        chat.push(userMessage, generatedImageMessage);
        querySelectorMock.mockReturnValue(null);

        await ToolManager.saveFunctionToolInvocations(sampleInvocations, null, { insertAt: 1 });

        expect(chat[1].extra.tool_invocations).toEqual(sampleInvocations);
        expect(chat[2]).toBe(generatedImageMessage);
        expect(addOneMessage).toHaveBeenCalledWith(chat[1]);
        expect(updateViewMessageIds).not.toHaveBeenCalled();
    });
});
