import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * Builds OpenRouter requests with the verbosity set to XHigh and to Max.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} models Model ids
 * @param {object} [overrides] Chat Completion settings
 * @returns {Promise<Record<string, string[]>>} What is sent for XHigh and for Max by model
 */
async function getSentVerbosity(page, models, overrides = {}) {
    return page.evaluate(async ({ models, overrides }) => {
        const { createGenerationParameters, oai_settings } = await import('./scripts/openai.js');
        const result = {};
        for (const model of models) {
            result[model] = [];
            for (const verbosity of ['xhigh', 'max']) {
                const settings = { ...oai_settings, chat_completion_source: 'openrouter', bias_preset_selected: '', ...overrides, verbosity };
                const { generate_data } = await createGenerationParameters(settings, model, 'quiet', []);
                result[model].push(generate_data.verbosity);
            }
        }
        return result;
    }, { models, overrides });
}

test.describe('Verbosity of Claude models', () => {
    test.beforeEach(testSetup.awaitST);

    test('XHigh and Max are sent to models that support them', async ({ page }) => {
        const expected = {
            'anthropic/claude-opus-4.5': ['high', 'high'],
            'anthropic/claude-opus-4.6': ['high', 'max'],
            'anthropic/claude-opus-4.7': ['xhigh', 'max'],
            'anthropic/claude-haiku-5.5': ['xhigh', 'max'],
            'anthropic/claude-mythos-5.2': ['xhigh', 'max'],
            '~anthropic/claude-opus-latest': ['xhigh', 'max'],
            '~anthropic/claude-haiku-latest': ['xhigh', 'max'],
        };
        expect(await getSentVerbosity(page, Object.keys(expected))).toEqual(expected);
    });

    test('latest Haiku gets High while reasoning is disabled', async ({ page }) => {
        const disabled = { show_thoughts: false, reasoning_effort: 'min' };
        expect(await getSentVerbosity(page, ['~anthropic/claude-haiku-latest'], disabled)).toEqual({ '~anthropic/claude-haiku-latest': ['high', 'high'] });
    });
});
