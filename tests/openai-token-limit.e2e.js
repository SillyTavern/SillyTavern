import { test, expect } from '@playwright/test';

test('a preset without connection data preserves the OpenAI token limit parameter', async ({ page }) => {
    await page.route('**/api/settings/save', route => route.fulfill({ json: {} }));
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.main_api = 'openai';
        Object.assign(settings.oai_settings, {
            chat_completion_source: 'openai',
            bind_preset_to_connection: true,
            openai_token_limit_parameter: 'max_completion_tokens',
            openai_max_tokens: 512,
        });
        data.settings = JSON.stringify(settings);
        data.openai_setting_names.push('No connection data', 'Invalid token key');
        data.openai_settings.push(JSON.stringify({ openai_max_tokens: 321 }), JSON.stringify({ openai_token_limit_parameter: 'invalid' }));
        await route.fulfill({ response, json: data });
    });
    await page.goto('/');
    await page.waitForFunction(() => !document.getElementById('preloader'));

    const applyPreset = name => page.evaluate(async presetName => {
        const { getPresetApplicationPromise, oai_settings } = await import('/scripts/openai.js');
        const manager = (await import('/scripts/preset-manager.js')).getPresetManager('openai');
        await manager.selectPreset(manager.findPreset(presetName));
        await getPresetApplicationPromise();
        return [oai_settings.openai_max_tokens, oai_settings.openai_token_limit_parameter];
    }, name);

    expect(await applyPreset('No connection data')).toEqual([321, 'max_completion_tokens']);
    await expect(page.locator('#openai_token_limit_parameter')).toHaveValue('max_completion_tokens');
    expect(await applyPreset('Invalid token key')).toEqual([321, 'auto']);
    await expect(page.locator('#openai_token_limit_parameter')).toHaveValue('auto');
});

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
