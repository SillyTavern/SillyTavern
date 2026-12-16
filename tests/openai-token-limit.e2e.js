import { test, expect } from '@playwright/test';

test('OpenAI token limits follow the GPT major version unless overridden', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => !document.getElementById('preloader'));

    const limits = await page.evaluate(async () => {
        const { createGenerationParameters, oai_settings } = await import('/scripts/openai.js');
        const { ChatCompletionService } = await import('/scripts/custom-request.js');
        const settings = {
            ...oai_settings,
            chat_completion_source: 'openai',
            openai_token_limit_parameter: 'auto',
            openai_max_tokens: 512,
            reverse_proxy: '',
            function_calling: false,
            bias_preset_selected: '',
        };
        const limitKeys = payload => Object.fromEntries(Object.entries(payload)
            .filter(([key]) => key === 'max_tokens' || key === 'max_completion_tokens'));
        const results = {};
        for (const model of ['gpt-4o', 'gpt-7', 'gpt-7.1-mini', 'gpt-10', 'alias']) {
            const { generate_data } = await createGenerationParameters(settings, model, 'quiet', []);
            results[model] = limitKeys(generate_data);
        }
        const request = { chat_completion_source: 'openai', model: 'gpt-7', messages: [], max_tokens: 123 };
        results.preset = limitKeys(await ChatCompletionService.presetToGeneratePayload(settings, {}, request));
        settings.openai_token_limit_parameter = 'max_tokens';
        results.manual = limitKeys((await createGenerationParameters(settings, 'gpt-7', 'quiet', [])).generate_data);
        return results;
    });

    expect(limits).toEqual({
        'gpt-4o': { max_tokens: 512 },
        'gpt-7': { max_completion_tokens: 512 },
        'gpt-7.1-mini': { max_completion_tokens: 512 },
        'gpt-10': { max_completion_tokens: 512 },
        'alias': { max_tokens: 512 },
        'preset': { max_completion_tokens: 123 },
        'manual': { max_tokens: 512 },
    });
});
