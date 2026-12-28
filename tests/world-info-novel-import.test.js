import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const worldInfoUrl = new URL('../public/scripts/world-info.js', import.meta.url);
const keptModules = ['./constants.js', './world-info-character-filter.js'];
const mockedExports = {
    debounce: fn => fn,
    extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
    checkOverwriteExistingData: async () => true,
    getSanitizedFilename: async name => name,
    getRequestHeaders: () => ({}),
    parseJsonFile: async file => JSON.parse(file.text),
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
};

// world-info.js imports most of the app, so everything it imports is replaced, except for the modules without dependencies
for (const [, names, modulePath] of fs.readFileSync(worldInfoUrl, 'utf8').matchAll(/^import \{([^}]+)\} from '([^']+)';/gm)) {
    if (!keptModules.includes(modulePath)) {
        const exports = names.split(',').map(name => name.trim()).filter(Boolean).map(name => [name, mockedExports[name] ?? jest.fn()]);
        jest.unstable_mockModule(fileURLToPath(new URL(modulePath, worldInfoUrl)), () => Object.fromEntries(exports));
    }
}

const jqueryElement = new Proxy({}, { get: () => () => jqueryElement });
global.$ = () => jqueryElement;
global.toastr = { error: jest.fn(), success: jest.fn() };
global.fetch = jest.fn();

let importWorldInfo;

beforeAll(async () => {
    ({ importWorldInfo } = await import('../public/scripts/world-info.js'));
});

beforeEach(() => {
    global.fetch.mockReset().mockResolvedValue({ ok: true, json: async () => ({}) });
});

/**
 * Imports a NovelAI lorebook and returns the entries that are sent to the server.
 * @param {object[]} entries NovelAI lorebook entries
 * @returns {Promise<object>} World Info entries
 */
async function importNovelEntries(entries) {
    await importWorldInfo({ name: 'novel.lorebook', text: JSON.stringify({ lorebookVersion: 5, entries }) });
    expect(global.toastr.error).not.toHaveBeenCalled();
    const [url, { body }] = global.fetch.mock.calls[0];
    expect(url).toBe('/api/worldinfo/import');
    return JSON.parse(body.get('convertedData')).entries;
}

describe('NovelAI lorebook import', () => {
    test('an "Always On" entry becomes a constant entry', async () => {
        const entries = await importNovelEntries([
            { text: 'Magic is outlawed.', displayName: 'World', keys: [], enabled: true, forceActivation: true },
            { text: 'Aria is a knight.', displayName: 'Aria', keys: ['aria'], enabled: true, forceActivation: false },
            { text: 'Old entry.', displayName: 'Old', keys: ['old'], enabled: true },
        ]);

        expect(entries[0]).toMatchObject({ content: 'Magic is outlawed.', key: [], constant: true, disable: false });
        expect(entries[1]).toMatchObject({ content: 'Aria is a knight.', key: ['aria'], constant: false });
        expect(entries[2]).toMatchObject({ content: 'Old entry.', key: ['old'], constant: false });
    });
});
