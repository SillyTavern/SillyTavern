import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/script.js', () => ({
    event_types: {},
    eventSource: {},
    getRequestHeaders: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/secrets.js', () => ({
    SECRET_KEYS: {},
    secret_state: {},
    writeSecret: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    getBase64Async: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: jest.fn(),
}));
jest.unstable_mockModule('../public/scripts/extensions/tts/index.js', () => ({
    saveTtsProviderSettings: jest.fn(),
}));

const { ElevenLabsTtsProvider } = await import('../public/scripts/extensions/tts/elevenlabs.js');

describe('ElevenLabsTtsProvider history lookup', () => {
    const entry = { text: 'Hello', voice_id: 'voice-1' };

    test('selects audio from the requested model even if older model audio matches text and voice', async () => {
        const provider = new ElevenLabsTtsProvider();
        provider.settings = { model: 'eleven_v3' };
        provider.fetchTtsHistory = jest.fn(async () => [
            { ...entry, model_id: 'eleven_multilingual_v2', history_item_id: 'old' },
            { ...entry, model_id: 'eleven_v3', history_item_id: 'matching' },
        ]);
        await expect(provider.findTtsGenerationInHistory('Hello', 'voice-1')).resolves.toBe('matching');
    });

    test('does not reuse history with a different or unspecified model', async () => {
        const provider = new ElevenLabsTtsProvider();
        provider.settings = { model: 'eleven_v3' };
        provider.fetchTtsHistory = jest.fn(async () => [
            { ...entry, model_id: 'eleven_multilingual_v2', history_item_id: 'old' },
            { ...entry, history_item_id: 'unknown' },
        ]);
        await expect(provider.findTtsGenerationInHistory('Hello', 'voice-1')).resolves.toBe('');
    });

    test('uses the synthesis fallback model when no model is set', async () => {
        const provider = new ElevenLabsTtsProvider();
        provider.settings = {};
        provider.fetchTtsHistory = jest.fn(async () => [
            { ...entry, model_id: 'eleven_monolingual_v1', history_item_id: 'matching' },
        ]);
        await expect(provider.findTtsGenerationInHistory('Hello', 'voice-1')).resolves.toBe('matching');
    });
});
