import { describe, expect, test } from '@jest/globals';
import { migrateRemovedApis } from '../public/scripts/removed-apis.js';

describe('migrateRemovedApis', () => {
    test('moves AI Horde to Chat Completion with OpenRouter', () => {
        const settings = { main_api: 'koboldhorde', oai_settings: { chat_completion_source: 'openai' } };
        const result = migrateRemovedApis(settings);
        expect(settings.main_api).toBe('openai');
        expect(settings.oai_settings.chat_completion_source).toBe('openrouter');
        expect(result.changed).toBe(true);
        expect(result.notices).toHaveLength(1);
    });

    test('moves NovelAI to Chat Completion with OpenRouter', () => {
        const settings = { main_api: 'novel', oai_settings: {} };
        const result = migrateRemovedApis(settings);
        expect(settings.main_api).toBe('openai');
        expect(settings.oai_settings.chat_completion_source).toBe('openrouter');
        expect(result.notices).toHaveLength(1);
    });

    test('sets Chat Completion with OpenRouter when no API is saved, without a notice', () => {
        const settings = {};
        const result = migrateRemovedApis(settings);
        expect(settings.main_api).toBe('openai');
        // Old settings files keep the Chat Completion settings at the top level.
        expect(settings.chat_completion_source).toBe('openrouter');
        expect(result.changed).toBe(true);
        expect(result.notices).toHaveLength(0);
    });

    test('moves KoboldAI Classic to the Custom source, with its server URL ending in /v1 instead of /api', () => {
        const settings = { main_api: 'kobold', kai_settings: { api_server: 'http://127.0.0.1:5001/api/' }, oai_settings: {} };
        const result = migrateRemovedApis(settings);
        expect(settings.main_api).toBe('openai');
        expect(settings.oai_settings).toEqual({ chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:5001/v1', custom_include_headers: '', custom_include_body: '', custom_exclude_body: '' });
        expect(result.notices).toHaveLength(1);
    });

    test('clears the Custom URL when no KoboldAI or KoboldCpp URL is saved', () => {
        const settings = { main_api: 'kobold', oai_settings: { custom_url: 'http://other.test/v1' } };
        migrateRemovedApis(settings);
        expect(settings.oai_settings.custom_url).toBe('');
    });

    test('prefers the saved KoboldCpp URL over the KoboldAI Classic one', () => {
        const settings = { main_api: 'kobold', kai_settings: { api_server: 'http://old.test/api' }, textgenerationwebui_settings: { server_urls: { koboldcpp: 'http://127.0.0.1:5001' } }, oai_settings: {} };
        migrateRemovedApis(settings);
        expect(settings.oai_settings.custom_url).toBe('http://127.0.0.1:5001/v1');
    });

    test('falls back to the legacy flat api_server for KoboldAI Classic', () => {
        const settings = { main_api: 'kobold', api_server: 'http://example.test/api' };
        migrateRemovedApis(settings);
        expect(settings.custom_url).toBe('http://example.test/v1');
    });

    test('replaces removed tokenizers with Best match', () => {
        for (const id of [4, 5, 6, 9, 10]) {
            const settings = { main_api: 'openai', power_user: { tokenizer: id } };
            const result = migrateRemovedApis(settings);
            expect(settings.power_user.tokenizer).toBe(99);
            expect(result.changed).toBe(true);
            expect(result.notices).toHaveLength(0);
        }
    });

    test('deletes the Extras API connection settings and the RVC and ChromaDB settings', () => {
        const settings = {
            main_api: 'openai',
            extension_settings: {
                apiUrl: 'http://localhost:5100',
                apiKey: 'secret',
                autoConnect: true,
                rvc: { enabled: true },
                chromadb: {},
                notifyUpdates: true,
                memory: { source: 'main' },
            },
        };
        const result = migrateRemovedApis(settings);
        expect(settings.extension_settings).toEqual({ notifyUpdates: true, memory: { source: 'main' } });
        expect(result).toEqual({ changed: true, notices: [] });
    });

    test('leaves supported settings alone', () => {
        const settings = {
            main_api: 'openai',
            oai_settings: { chat_completion_source: 'claude' },
            power_user: { tokenizer: 12 },
            extension_settings: { notifyUpdates: false, tts: {} },
        };
        const copy = structuredClone(settings);
        const result = migrateRemovedApis(settings);
        expect(settings).toEqual(copy);
        expect(result).toEqual({ changed: false, notices: [] });
    });
});

describe('Text Completion', () => {
    /**
     * @param {object} textgenerationwebui_settings Text Completion settings
     * @returns {{ settings: object, result: { changed: boolean, notices: string[] } }}
     */
    function migrate(textgenerationwebui_settings) {
        const settings = {
            main_api: 'textgenerationwebui',
            max_context: 16384,
            amount_gen: 512,
            textgenerationwebui_settings,
            oai_settings: { chat_completion_source: 'openai', openai_max_context: 4095, openai_max_tokens: 300, stream_openai: false },
        };
        return { settings, result: migrateRemovedApis(settings) };
    }

    test('moves a local server to the Custom source, at its /v1 URL, with the same limits', () => {
        const { settings, result } = migrate({ type: 'koboldcpp', streaming: true, server_urls: { koboldcpp: 'http://127.0.0.1:5001/' }, llamacpp_model: 'other-model' });
        expect(settings.main_api).toBe('openai');
        expect(settings.oai_settings).toEqual({
            chat_completion_source: 'custom',
            custom_url: 'http://127.0.0.1:5001/v1',
            custom_model: '',
            custom_include_headers: '',
            custom_include_body: '',
            custom_exclude_body: '',
            openai_max_context: 16384,
            openai_max_tokens: 512,
            stream_openai: true,
        });
        expect(result).toMatchObject({ changed: true, notices: [expect.stringContaining('Custom')] });
    });

    test('does not add a second /v1, and uses the custom model for Text Generation WebUI', () => {
        const { settings } = migrate({ type: 'ooba', server_urls: { ooba: 'http://127.0.0.1:5000/v1' }, custom_model: 'my-model' });
        expect(settings.oai_settings).toMatchObject({ custom_url: 'http://127.0.0.1:5000/v1', custom_model: 'my-model' });
    });

    test('points hosted services at their OpenAI-compatible URLs', () => {
        expect(migrate({ type: 'togetherai', togetherai_model: 'm' }).settings.oai_settings).toMatchObject({ custom_url: 'https://api.together.xyz/v1', custom_model: 'm' });
        expect(migrate({ type: 'dreamgen' }).settings.oai_settings).toMatchObject({ custom_url: 'https://dreamgen.com/api/openai/v1', custom_model: '' });
    });

    test('moves OpenRouter to the OpenRouter source with the same model', () => {
        const { settings } = migrate({ type: 'openrouter', openrouter_model: 'meta-llama/llama-3-70b' });
        expect(settings.oai_settings).toMatchObject({ chat_completion_source: 'openrouter', openrouter_model: 'meta-llama/llama-3-70b' });
    });

    test('falls back to OpenRouter for an unknown type', () => {
        const { settings, result } = migrate({ type: 'something-else' });
        expect(settings.oai_settings.chat_completion_source).toBe('openrouter');
        expect(result.notices[0]).toContain('OpenRouter');
    });

    test('runs once', () => {
        const { settings } = migrate({ type: 'vllm', server_urls: { vllm: 'http://127.0.0.1:8000' } });
        expect(migrateRemovedApis(settings)).toEqual({ changed: false, notices: [] });
    });

    test('changes Text Completion connection profiles to Chat Completion and drops what Chat Completion lacks', () => {
        const profiles = [
            { id: '1', mode: 'tc', api: 'kcpp', 'api-url': 'http://127.0.0.1:5001', model: 'm', preset: 'Universal-Light', instruct: 'ChatML', 'instruct-state': 'true', context: 'ChatML', tokenizer: 'Best match', 'secret-id': 'abc', 'stop-strings': '[]' },
            { id: '2', mode: 'tc', api: 'openrouter-text', 'api-url': '', model: 'meta-llama/llama-3-70b' },
            { id: '3', mode: 'tc', api: 'mancer' },
            { id: '4', mode: 'cc', api: 'claude', preset: 'Default' },
        ];
        const settings = { main_api: 'openai', extension_settings: { connectionManager: { profiles } } };
        expect(migrateRemovedApis(settings).changed).toBe(true);
        expect(profiles).toEqual([
            { id: '1', mode: 'cc', api: 'custom', 'api-url': 'http://127.0.0.1:5001/v1', model: 'm', 'secret-id': 'abc', 'stop-strings': '[]' },
            { id: '2', mode: 'cc', api: 'openrouter', model: 'meta-llama/llama-3-70b' },
            { id: '3', mode: 'cc', api: 'custom', 'api-url': 'https://neuro.mancer.tech/oai/v1' },
            { id: '4', mode: 'cc', api: 'claude', preset: 'Default' },
        ]);
    });
});

describe('local server URLs of captioning and vector storage', () => {
    const textgenerationwebui_settings = {
        server_urls: { ollama: 'http://127.0.0.1:11434', vllm: 'http://127.0.0.1:8000', koboldcpp: 'http://127.0.0.1:5001' },
        ollama_model: 'llava:latest',
        vllm_model: 'Qwen/Qwen2.5-VL-7B-Instruct',
    };

    test('uses the Text Completion URL when the secondary URL was off or never saved', () => {
        const settings = {
            textgenerationwebui_settings,
            extension_settings: {
                caption: { multimodal_api: 'ollama', alt_endpoint_url: 'http://unused' },
                vectors: { source: 'koboldcpp', use_alt_endpoint: false, alt_endpoint_url: 'http://unused' },
            },
        };
        expect(migrateRemovedApis(settings).changed).toBe(true);
        expect(settings.extension_settings.caption).toEqual({ multimodal_api: 'ollama', server_url: 'http://127.0.0.1:11434' });
        expect(settings.extension_settings.vectors).toEqual({ source: 'koboldcpp', server_url: 'http://127.0.0.1:5001' });
    });

    test('keeps the secondary URL when it was on', () => {
        const settings = {
            textgenerationwebui_settings,
            extension_settings: { caption: { multimodal_api: 'vllm', alt_endpoint_enabled: true, alt_endpoint_url: 'http://other:8000' } },
        };
        migrateRemovedApis(settings);
        expect(settings.extension_settings.caption).toEqual({ multimodal_api: 'vllm', server_url: 'http://other:8000' });
    });

    test('runs once, so a cleared URL stays cleared', () => {
        const settings = { textgenerationwebui_settings, extension_settings: { vectors: { source: 'ollama' } } };
        migrateRemovedApis(settings);
        expect(settings.extension_settings.vectors.server_url).toBe('http://127.0.0.1:11434');

        settings.extension_settings.vectors.server_url = '';
        expect(migrateRemovedApis(settings).changed).toBe(false);
        expect(settings.extension_settings.vectors.server_url).toBe('');
    });

    test('replaces the "currently selected" captioning models with the Text Completion model', () => {
        const ollama = { textgenerationwebui_settings, extension_settings: { caption: { multimodal_api: 'ollama', multimodal_model: 'ollama_current', ollama_custom_model: 'old' } } };
        migrateRemovedApis(ollama);
        expect(ollama.extension_settings.caption).toMatchObject({ multimodal_model: 'ollama_custom', ollama_custom_model: 'llava:latest' });

        const vllm = { textgenerationwebui_settings, extension_settings: { caption: { multimodal_api: 'vllm', multimodal_model: 'vllm_current' } } };
        migrateRemovedApis(vllm);
        expect(vllm.extension_settings.caption).toMatchObject({ multimodal_model: 'vllm_custom', vllm_model: 'Qwen/Qwen2.5-VL-7B-Instruct' });
    });
});
