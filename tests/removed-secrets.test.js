import { beforeAll, afterAll, describe, test, expect } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// secrets.js reads this config value at module load. Environment variables take precedence over
// config.yaml, so setting it here lets the module import without a config file.
process.env.SILLYTAVERN_ALLOWKEYSEXPOSURE = 'false';

/** @type {import('../src/endpoints/secrets.js')} */
let secrets;
let workDir;

beforeAll(async () => {
    secrets = await import('../src/endpoints/secrets.js');
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-secrets-'));
});

afterAll(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
});

/**
 * Writes a user's settings and secrets, runs the startup clean-up, and returns the secrets file.
 * @param {object} settings settings.json contents
 * @param {object} saved secrets.json contents
 * @returns {object} secrets.json after the clean-up
 */
function runCleanUp(settings, saved) {
    const root = fs.mkdtempSync(path.join(workDir, 'user-'));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify(saved));
    secrets.deleteRemovedSecrets([{ root, backups: root }]);
    return JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8'));
}

const key = (value) => [{ id: `id-${value}`, value, label: value, active: true }];

describe('startup clean-up of Text Completion secrets', () => {
    test('copies the key of the selected Text Completion type to the Custom source, then deletes the removed keys', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'tabby' } },
            { api_key_tabby: key('tabby'), api_key_mancer: key('mancer'), api_key_openai: key('openai') },
        );
        expect(result).toEqual({ api_key_custom: key('tabby'), api_key_openai: key('openai') });
    });

    test('keeps a key that captioning or Vector Storage still use', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp' } },
            { api_key_koboldcpp: key('kobold') },
        );
        expect(result).toEqual({ api_key_custom: key('kobold'), api_key_koboldcpp: key('kobold') });
    });

    test('does not replace a saved Custom key', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'vllm' } },
            { api_key_vllm: key('vllm'), api_key_custom: key('custom') },
        );
        expect(result.api_key_custom).toEqual(key('custom'));
    });

    test('copies nothing when Chat Completion was already selected', () => {
        const result = runCleanUp(
            { main_api: 'openai', textgenerationwebui_settings: { type: 'tabby' } },
            { api_key_tabby: key('tabby') },
        );
        expect(result).toEqual({});
    });
});
