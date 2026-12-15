import { beforeAll, describe, expect, jest, test } from '@jest/globals';

global.$ = jest.fn(() => ({}));
const fn = () => jest.fn();
const stub = (keys) => Object.fromEntries(keys.map((k) => [k, fn()]));
for (const [mod, exports] of [
    ['../public/lib.js', stub(['moment'])],
    ['../public/script.js', { ...stub(['closeMessageEditor', 'messageFormatting', 'saveChatConditional', 'saveChatDebounced', 'saveSettingsDebounced', 'substituteParams', 'syncMesToSwipe', 'updateMessageBlock']), chat: [], event_types: {}, eventSource: { emit: fn() }, main_api: 'openai' }],
    ['../public/scripts/extensions/regex/engine.js', { getRegexedString: fn(), regex_placement: {} }],
    ['../public/scripts/i18n.js', stub(['getCurrentLocale', 't', 'translate'])],
    ['../public/scripts/macros/macro-system.js', { macros: {}, MacroCategory: {} }],
    ['../public/scripts/openai.js', { chat_completion_sources: { MAKERSUITE: 'makersuite', VERTEXAI: 'vertexai', OPENROUTER: 'openrouter' }, getChatCompletionModel: fn(), oai_settings: { chat_completion_source: 'makersuite' } }],
    ['../public/scripts/popup.js', { Popup: {} }],
    ['../public/scripts/power-user.js', { performFuzzySearch: fn(), power_user: {} }],
    ['../public/scripts/preset-manager.js', stub(['getPresetManager'])],
    ['../public/scripts/slash-commands/SlashCommand.js', { SlashCommand: {} }],
    ['../public/scripts/slash-commands/SlashCommandArgument.js', { ARGUMENT_TYPE: {}, SlashCommandArgument: {}, SlashCommandNamedArgument: {} }],
    ['../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', { commonEnumProviders: {}, enumIcons: {} }],
    ['../public/scripts/slash-commands/SlashCommandEnumValue.js', { enumTypes: {}, SlashCommandEnumValue: {} }],
    ['../public/scripts/slash-commands/SlashCommandParser.js', { SlashCommandParser: {} }],
    ['../public/scripts/textgen-settings.js', { textgen_types: {}, textgenerationwebui_settings: {} }],
    ['../public/scripts/util/stream-fadein.js', stub(['applyStreamFadeIn'])],
    ['../public/scripts/utils.js', stub(['copyText', 'escapeRegex', 'isFalseBoolean', 'isTrueBoolean', 'setDatasetProperty', 'stringToRange', 'trimSpaces'])],
]) {
    jest.unstable_mockModule(mod, () => exports);
}

let extractReasoningSignatureFromData;
beforeAll(async () => { ({ extractReasoningSignatureFromData } = await import('../public/scripts/reasoning.js')); });

describe('extractReasoningSignatureFromData', () => {
    test('extracts signature only when a single visible text part owns it on direct Gemini', () => {
        const ms = { mainApi: 'openai', chatCompletionSource: 'makersuite' };
        const single = { responseContent: { parts: [
            { text: 'thinking', thought: true, thoughtSignature: 'sig-thought' },
            { functionCall: { name: 'lookup', args: {} }, thoughtSignature: 'sig-tool' },
            { text: 'Answer', thoughtSignature: 'sig-visible' },
        ] } };
        expect(extractReasoningSignatureFromData(single, ms)).toBe('sig-visible');
        expect(extractReasoningSignatureFromData(single, { mainApi: 'openai', chatCompletionSource: 'vertexai' })).toBe('sig-visible');
        expect(extractReasoningSignatureFromData({ responseContent: { parts: [{ text: 'thought', thought: true, thoughtSignature: 'sig-t' }, { text: 'Answer' }] } }, ms)).toBeNull();
        expect(extractReasoningSignatureFromData({ responseContent: { parts: [{ text: 'A', thoughtSignature: 'sig-a' }, { text: 'B', thoughtSignature: 'sig-b' }] } }, ms)).toBeNull();
    });

    test('excludes trailing tool signatures and malformed details on OpenRouter', () => {
        const or = { mainApi: 'openai', chatCompletionSource: 'openrouter' };
        const details = [
            { type: 'reasoning.encrypted', data: 'sig-no-id' }, { id: 'rs_1', type: 'reasoning.encrypted', data: 'sig-text' },
            { id: 'tool_1', type: 'reasoning.encrypted', data: 'sig-tool' }, { id: 'call_2', type: 'reasoning.encrypted', data: 'sig-call' },
            { id: 'fc123', type: 'reasoning.encrypted', data: 'sig-fc' }, null, { id: 'rs_bad', type: 'reasoning.encrypted', data: { invalid: true } },
        ];
        expect(extractReasoningSignatureFromData({ choices: [{ message: { tool_calls: [{ id: 'fc123' }], reasoning_details: details } }] }, or)).toBe('sig-text');
        expect(extractReasoningSignatureFromData({ choices: [{ message: { tool_calls: [{ id: 'fc123' }], reasoning_details: [{ id: 'fc123', type: 'reasoning.encrypted', data: 'sig-fc' }] } }] }, or)).toBeNull();
    });
});
