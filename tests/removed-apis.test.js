import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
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

    test('moves KoboldAI Classic to KoboldCpp and copies the server URL without /api', () => {
        const settings = { main_api: 'kobold', kai_settings: { api_server: 'http://127.0.0.1:5001/api/' } };
        const result = migrateRemovedApis(settings);
        expect(settings.main_api).toBe('textgenerationwebui');
        expect(settings.textgenerationwebui_settings.type).toBe('koboldcpp');
        expect(settings.textgenerationwebui_settings.server_urls.koboldcpp).toBe('http://127.0.0.1:5001');
        expect(result.notices).toHaveLength(1);
    });

    test('falls back to the legacy flat api_server for KoboldAI Classic', () => {
        const settings = { main_api: 'kobold', api_server: 'http://example.test/api' };
        migrateRemovedApis(settings);
        expect(settings.textgenerationwebui_settings.server_urls.koboldcpp).toBe('http://example.test');
    });

    test('keeps a KoboldCpp URL that is already set', () => {
        const settings = {
            main_api: 'kobold',
            kai_settings: { api_server: 'http://old.test/api' },
            textgenerationwebui_settings: { type: 'ooba', server_urls: { koboldcpp: 'http://kept.test' } },
        };
        migrateRemovedApis(settings);
        expect(settings.textgenerationwebui_settings.server_urls.koboldcpp).toBe('http://kept.test');
    });

    test('replaces removed tokenizers with Best match', () => {
        for (const id of [4, 5, 10]) {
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
            main_api: 'textgenerationwebui',
            textgenerationwebui_settings: { type: 'koboldcpp' },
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

describe('local server URLs of captioning and vector storage', () => {
    const textgenerationwebui_settings = {
        server_urls: { ollama: 'http://127.0.0.1:11434', vllm: 'http://127.0.0.1:8000', koboldcpp: 'http://127.0.0.1:5001' },
        ollama_model: 'llava:latest',
        vllm_model: 'Qwen/Qwen2.5-VL-7B-Instruct',
    };

    test('copies the Text Completion URL when the secondary URL was off', () => {
        const settings = {
            textgenerationwebui_settings,
            extension_settings: {
                caption: { multimodal_api: 'ollama', alt_endpoint_enabled: false, alt_endpoint_url: 'http://stale' },
                vectors: { source: 'koboldcpp', use_alt_endpoint: false, alt_endpoint_url: '' },
            },
        };
        const result = migrateRemovedApis(settings);
        expect(result.changed).toBe(true);
        expect(settings.extension_settings.caption).toEqual({ multimodal_api: 'ollama', alt_endpoint_url: 'http://127.0.0.1:11434' });
        expect(settings.extension_settings.vectors).toEqual({ source: 'koboldcpp', alt_endpoint_url: 'http://127.0.0.1:5001' });
    });

    test('keeps the secondary URL when it was on', () => {
        const settings = {
            textgenerationwebui_settings,
            extension_settings: { vectors: { source: 'ollama', use_alt_endpoint: true, alt_endpoint_url: 'http://other:11434' } },
        };
        migrateRemovedApis(settings);
        expect(settings.extension_settings.vectors).toEqual({ source: 'ollama', alt_endpoint_url: 'http://other:11434' });
    });

    test('fills an empty captioning URL once when the checkbox was never saved', () => {
        const settings = { textgenerationwebui_settings, extension_settings: { caption: { multimodal_api: 'vllm' } } };
        expect(migrateRemovedApis(settings).changed).toBe(true);
        expect(settings.extension_settings.caption.alt_endpoint_url).toBe('http://127.0.0.1:8000');

        settings.extension_settings.caption.alt_endpoint_url = 'http://edited:8000';
        expect(migrateRemovedApis(settings).changed).toBe(false);
        expect(settings.extension_settings.caption.alt_endpoint_url).toBe('http://edited:8000');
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

describe('main API selector', () => {
    test('has no options for AI Horde, NovelAI or KoboldAI Classic', () => {
        const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
        const select = indexHtml.match(/<select id="main_api">([\s\S]*?)<\/select>/);
        expect(select).not.toBeNull();
        const values = [...select[1].matchAll(/<option\b[^>]*\bvalue="([^"]*)"/g)].map(m => m[1]);
        expect(values).toEqual(expect.arrayContaining(['textgenerationwebui', 'openai']));
        expect(values).not.toContain('kobold');
        expect(values).not.toContain('koboldhorde');
        expect(values).not.toContain('novel');
    });
});
