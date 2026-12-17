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
 * @param {object} settings settings.json contents. Replaced in place by the file after the clean-up.
 * @param {object} saved secrets.json contents
 * @returns {object} secrets.json after the clean-up
 */
function runCleanUp(settings, saved) {
    const root = fs.mkdtempSync(path.join(workDir, 'user-'));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify(saved));
    secrets.deleteRemovedSecrets([{ root, backups: root }]);
    Object.assign(settings, JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')));
    return JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8'));
}

const key = (value) => [{ id: `id-${value}`, value, label: value, active: true }];

describe('startup clean-up of Text Completion secrets', () => {
    test('copies the key of the selected Text Completion type to the Custom source', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'tabby' } },
            { api_key_tabby: key('tabby'), api_key_mancer: key('mancer'), api_key_openai: key('openai') },
        );
        // The Text Completion keys stay until the browser saves the migrated settings.
        expect(result).toEqual({ api_key_custom: key('tabby'), api_key_tabby: key('tabby'), api_key_mancer: key('mancer'), api_key_openai: key('openai') });
    });

    test('gives the same result at a second startup, then deletes the keys once the settings are migrated', () => {
        const root = fs.mkdtempSync(path.join(workDir, 'user-'));
        const write = (name, data) => fs.writeFileSync(path.join(root, name), JSON.stringify(data));
        const run = () => {
            secrets.deleteRemovedSecrets([{ root, backups: root }]);
            return JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8'));
        };
        write('settings.json', { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'tabby' } });
        write('secrets.json', { api_key_tabby: key('tabby'), api_key_mancer: key('mancer') });
        expect(run()).toEqual({ api_key_custom: key('tabby'), api_key_tabby: key('tabby'), api_key_mancer: key('mancer') });
        expect(run()).toEqual({ api_key_custom: key('tabby'), api_key_tabby: key('tabby'), api_key_mancer: key('mancer') });
        write('settings.json', { main_api: 'openai' });
        expect(run()).toEqual({ api_key_custom: key('tabby') });
    });

    test('gives KoboldAI Classic users the KoboldCpp key', () => {
        const result = runCleanUp({ main_api: 'kobold' }, { api_key_koboldcpp: key('kobold'), api_key_custom: key('custom') });
        expect(result.api_key_custom).toEqual([{ ...key('custom')[0], active: false }, ...key('kobold')]);
    });

    test('keeps a key that captioning or Vector Storage still use', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp' } },
            { api_key_koboldcpp: key('kobold') },
        );
        expect(result).toEqual({ api_key_custom: key('kobold'), api_key_koboldcpp: key('kobold') });
    });

    test('makes a saved Custom key inactive, so it is not sent to the Text Completion server', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'ollama' } },
            { api_key_custom: key('custom') },
        );
        expect(result.api_key_custom).toEqual([{ ...key('custom')[0], active: false }]);
    });

    test('copies the key each Text Completion profile uses, as an inactive Custom key with the same ID', () => {
        const tabbyKeys = [...key('tabby'), { id: 'id-tabby-2', value: 'tabby-2', label: 'tabby-2', active: false }];
        const settings = {
            main_api: 'openai',
            extension_settings: { connectionManager: { profiles: [
                { id: 'p1', mode: 'tc', api: 'tabby', 'secret-id': 'id-tabby-2' },
                { id: 'p2', mode: 'tc', api: 'kcpp' },
            ] } },
        };
        const result = runCleanUp(settings, { api_key_tabby: tabbyKeys, api_key_koboldcpp: key('kobold') });
        expect(result.api_key_custom).toEqual([
            { ...tabbyKeys[1], active: false },
            { ...key('kobold')[0], active: false },
        ]);
        expect(settings.extension_settings.connectionManager.profiles.map(p => p['secret-id'])).toEqual(['id-tabby-2', 'id-kobold']);
    });

    test('copies nothing when Chat Completion was already selected', () => {
        const result = runCleanUp(
            { main_api: 'openai', textgenerationwebui_settings: { type: 'tabby' } },
            { api_key_tabby: key('tabby') },
        );
        expect(result).toEqual({});
    });
});
