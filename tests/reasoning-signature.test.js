import { beforeAll, describe, expect, jest, test } from '@jest/globals';

global.$ = jest.fn(() => ({}));
const fn = () => jest.fn();
const stub = (keys) => Object.fromEntries(keys.map((k) => [k, fn()]));
for (const [mod, exports] of [
    ['../public/lib.js', stub(['moment'])],
    ['../public/script.js', { ...stub(['closeMessageEditor', 'messageFormatting', 'saveChatConditional', 'saveChatDebounced', 'saveSettingsDebounced', 'substituteParams', 'syncMesToSwipe', 'updateMessageBlock']), chat: [], event_types: {}, eventSource: { emit: fn() }, main_api: 'openai' }],
    ['../public/scripts/extensions/regex/engine.js', {
        regex_placement: { REASONING: 'reasoning' },
        getRegexedString: (text, placement) => placement === 'reasoning' ? text.replace('marker', 'filtered') : text,
    }],
    ['../public/scripts/i18n.js', stub(['getCurrentLocale', 't', 'translate'])],
    ['../public/scripts/macros/macro-system.js', { macros: {}, MacroCategory: {} }],
    ['../public/scripts/openai.js', { chat_completion_sources: { MAKERSUITE: 'makersuite', VERTEXAI: 'vertexai', OPENROUTER: 'openrouter' }, getChatCompletionModel: fn(), oai_settings: { chat_completion_source: 'makersuite' } }],
    ['../public/scripts/popup.js', { Popup: {} }],
    ['../public/scripts/power-user.js', { performFuzzySearch: fn(), power_user: { reasoning: { auto_parse: true, prefix: '<summary>', suffix: '</summary>' } } }],
    ['../public/scripts/preset-manager.js', stub(['getPresetManager'])],
    ['../public/scripts/slash-commands/SlashCommand.js', { SlashCommand: {} }],
    ['../public/scripts/slash-commands/SlashCommandArgument.js', { ARGUMENT_TYPE: {}, SlashCommandArgument: {}, SlashCommandNamedArgument: {} }],
    ['../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', { commonEnumProviders: {}, enumIcons: {} }],
    ['../public/scripts/slash-commands/SlashCommandEnumValue.js', { enumTypes: {}, SlashCommandEnumValue: {} }],
    ['../public/scripts/slash-commands/SlashCommandParser.js', { SlashCommandParser: {} }],
    ['../public/scripts/textgen-settings.js', { textgen_types: {}, textgenerationwebui_settings: {} }],
    ['../public/scripts/util/stream-fadein.js', stub(['applyStreamFadeIn'])],
    ['../public/scripts/utils.js', {
        ...stub(['copyText', 'isFalseBoolean', 'isTrueBoolean', 'setDatasetProperty', 'stringToRange']),
        escapeRegex: text => text, trimSpaces: text => text.trim(),
    }],
]) {
    jest.unstable_mockModule(mod, () => exports);
}

let extractReasoningSignatureFromData;
beforeAll(async () => { ({ extractReasoningSignatureFromData } = await import('../public/scripts/reasoning.js')); });

test('reasoning regex changes only the parsed block, not the swipe text', async () => {
    const { parseReasoningInSwipes } = await import('../public/scripts/reasoning.js');
    const swipes = ['<summary>marker</summary>Reply marker', 'Plain marker'];
    const info = swipes.map(() => ({ extra: {} }));

    parseReasoningInSwipes(swipes, info, 100);

    expect(swipes).toEqual(['Reply marker', 'Plain marker']);
    expect(info[0].extra.reasoning).toBe('filtered');
});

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
