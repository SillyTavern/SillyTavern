import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/extensions/tts/index.js', () => ({
    saveTtsProviderSettings: jest.fn(),
}));

const { GSVITtsProvider } = await import('../public/scripts/extensions/tts/gsvi.js');

describe('GSVITtsProvider voice lookup', () => {
    test('waits for the character list when the voice cache is empty', async () => {
        const provider = new GSVITtsProvider();
        provider.fetchCharacterList = jest.fn(async () => {
            await Promise.resolve();
            provider.voices = ['Alice'];
        });
        await expect(provider.getVoice('Alice')).resolves.toMatchObject({ name: 'Alice', voice_id: 'Alice' });
        expect(provider.fetchCharacterList).toHaveBeenCalledTimes(1);
    });

    test('uses a populated voice cache without fetching again', async () => {
        const provider = new GSVITtsProvider();
        provider.voices = ['Alice'];
        provider.fetchCharacterList = jest.fn();
        await expect(provider.getVoice('Alice')).resolves.toMatchObject({ voice_id: 'Alice' });
        expect(provider.fetchCharacterList).not.toHaveBeenCalled();
    });

    test('rejects an unknown voice after loading the list', async () => {
        const provider = new GSVITtsProvider();
        provider.fetchCharacterList = jest.fn(async () => {
            provider.voices = ['Alice'];
        });
        await expect(provider.getVoice('Bob')).rejects.toBe('TTS Voice name Bob not found');
    });
});
