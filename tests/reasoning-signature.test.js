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
    ['../public/scripts/util/message-dom-morph.js', stub(['morphMessageHtml', 'seedDetailsDefaultOpen'])],
    ['../public/scripts/util/stream-fadein.js', stub(['applyStreamFadeIn'])],
    ['../public/scripts/utils.js', stub(['copyText', 'escapeRegex', 'isFalseBoolean', 'isTrueBoolean', 'setDatasetProperty', 'stringToRange', 'trimSpaces'])],
]) {
    jest.unstable_mockModule(mod, () => exports);
}

let extractReasoningSignatureFromData;
beforeAll(async () => { ({ extractReasoningSignatureFromData } = await import('../public/scripts/reasoning.js')); });

describe('extractReasoningSignatureFromData', () => {
    test('returns the last signed text part for direct Gemini responses', () => {
        const ms = { mainApi: 'openai', chatCompletionSource: 'makersuite' };
        const vx = { mainApi: 'openai', chatCompletionSource: 'vertexai' };

        const standard = { responseContent: { parts: [
            { text: 'thinking', thought: true, thoughtSignature: 'sig-thought' },
            { text: 'Answer', thoughtSignature: 'sig-visible' },
            { functionCall: { name: 'lookup', args: {} }, thoughtSignature: 'sig-tool' },
        ] } };
        expect(extractReasoningSignatureFromData(standard, ms)).toBe('sig-visible');
        expect(extractReasoningSignatureFromData(standard, vx)).toBe('sig-visible');

        const trailingEmptySigned = { responseContent: { parts: [
            { text: 'Answer' },
            { text: '', thoughtSignature: 'sig-trailing-empty' },
        ] } };
        expect(extractReasoningSignatureFromData(trailingEmptySigned, ms)).toBe('sig-trailing-empty');

        const toolOnly = { responseContent: { parts: [
            { functionCall: { name: 'lookup', args: {} }, thoughtSignature: 'sig-tool' },
        ] } };
        expect(extractReasoningSignatureFromData(toolOnly, ms)).toBeNull();
    });
});
