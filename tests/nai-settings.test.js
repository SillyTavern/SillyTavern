import { beforeAll, describe, expect, jest, test } from '@jest/globals';

const jqueryElement = {
    append: jest.fn(function () { return this; }),
    children: jest.fn(() => ({ each: jest.fn() })),
    closest: jest.fn(function () { return this; }),
    detach: jest.fn(function () { return this; }),
    empty: jest.fn(function () { return this; }),
    find: jest.fn(function () { return this; }),
    on: jest.fn(function () { return this; }),
    prop: jest.fn(function () { return this; }),
    toggle: jest.fn(function () { return this; }),
    trigger: jest.fn(function () { return this; }),
    val: jest.fn(function () { return this; }),
};

global.$ = jest.fn(() => jqueryElement);

jest.unstable_mockModule('../public/script.js', () => ({
    abortStatusCheck: { signal: undefined },
    event_types: {},
    eventSource: { emit: jest.fn() },
    getRequestHeaders: jest.fn(),
    getStoppingStrings: jest.fn(),
    resultCheckStatus: jest.fn(),
    saveSettingsDebounced: jest.fn(),
    setGenerationParamsFromPreset: jest.fn(),
    setOnlineStatus: jest.fn(),
    startStatusLoading: jest.fn(),
    substituteParams: jest.fn(value => value),
}));
jest.unstable_mockModule('../public/scripts/power-user.js', () => ({
    MAX_CONTEXT_DEFAULT: 8192,
    MAX_RESPONSE_DEFAULT: 150,
    power_user: {},
}));
jest.unstable_mockModule('../public/scripts/tokenizers.js', () => ({
    getTextTokens: jest.fn(),
    guesstimate: jest.fn(value => Math.ceil(value.length / 4)),
    tokenizers: { NONE: 0, NERD: 1, NERD2: 2, LLAMA3: 3 },
}));
jest.unstable_mockModule('../public/scripts/sse-stream.js', () => ({ getEventSourceStream: jest.fn() }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    getSortableDelay: jest.fn(),
    getStringHash: jest.fn(),
    onlyUnique: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/logit-bias.js', () => ({
    BIAS_CACHE: new Map(),
    createNewLogitBiasEntry: jest.fn(),
    displayLogitBias: jest.fn(),
    getLogitBiasListResult: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/secrets.js', () => ({
    SECRET_KEYS: {},
    secret_state: {},
    writeSecret: jest.fn(),
}));

let getNovelOaMaxContextTokens;
let getNovelOaScaffoldedPrompt;
let loadNovelPreset;
let loadNovelSettings;
let naiSettings;

beforeAll(async () => {
    ({
        getNovelOaMaxContextTokens,
        getNovelOaScaffoldedPrompt,
        loadNovelPreset,
        loadNovelSettings,
        nai_settings: naiSettings,
    } = await import('../public/scripts/nai-settings.js'));
});

describe('NovelAI settings', () => {
    test('preserves a zero Math1 temperature when loading settings', () => {
        loadNovelSettings(
            { novelai_setting_names: [], novelai_settings: [] },
            { ...naiSettings, math1_temp: 0 },
        );
        expect(naiSettings.math1_temp).toBe(0);

        naiSettings.math1_temp = 1;
        loadNovelPreset({ ...naiSettings, genamt: 150, math1_temp: 0 });
        expect(naiSettings.math1_temp).toBe(0);
    });

    test('uses a system prompt that matches the GLM-4.6 or Xialong model', () => {
        naiSettings.oa_system_prompt = '';

        naiSettings.model_novel = 'xialong-v1';
        const xialongPrompt = getNovelOaScaffoldedPrompt('Story.');
        expect(xialongPrompt).toMatch(/^\[gMASK\]<sop><\|system\|>\nYou are Xialong/);
        expect(xialongPrompt).toMatch(/<\|user\|>\nWrite\.\/nothink<\|assistant\|>\n<think><\/think>\nStory\.$/);

        naiSettings.model_novel = 'glm-4-6';
        const glmPrompt = getNovelOaScaffoldedPrompt('Story.');
        expect(glmPrompt).toMatch(/^\[gMASK\]<sop><\|system\|>\nYou are a GLM-4\.6-based/);
        expect(glmPrompt).toMatch(/<think><\/think>\nUnderstood\. I will:\n[\s\S]*\[Of course, here you go:\]\n\nStory\.$/);
        expect(glmPrompt).not.toContain('Xialong');

        naiSettings.oa_system_prompt = 'Custom prompt.';
        expect(getNovelOaScaffoldedPrompt('Story.')).toContain('<|system|>\nCustom prompt.<|user|>');
    });

    test('leaves room in the context for the system prompt', () => {
        naiSettings.oa_system_prompt = '';
        naiSettings.model_novel = 'xialong-v1';
        const xialongContext = getNovelOaMaxContextTokens();
        naiSettings.model_novel = 'glm-4-6';
        const glmContext = getNovelOaMaxContextTokens();

        expect(xialongContext).toBeLessThan(28672);
        expect(glmContext).toBeLessThan(xialongContext - 500);
    });
});
