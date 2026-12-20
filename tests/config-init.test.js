import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'yaml';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { addMissingConfigValues } from '../src/config-init.js';

const oldEnvKey = 'SILLYTAVERN_DISABLETHUMBNAILS';
const newEnvKey = 'SILLYTAVERN_THUMBNAILS_ENABLED';
const oldFilterEnvKey = 'SILLYTAVERN_PRIVATEADDRESSWHITELIST_ENABLED';
const newFilterEnvKey = 'SILLYTAVERN_PRIVATEADDRESSWHITELIST_MODE';

describe('addMissingConfigValues', () => {
    let tempDirectory;
    let configPath;

    beforeEach(() => {
        tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillytavern-config-'));
        configPath = path.join(tempDirectory, 'config.yaml');
        fs.writeFileSync(configPath, '{}\n');
        delete process.env[oldEnvKey];
        delete process.env[newEnvKey];
        delete process.env[oldFilterEnvKey];
        delete process.env[newFilterEnvKey];
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        delete process.env[oldEnvKey];
        delete process.env[newEnvKey];
        delete process.env[oldFilterEnvKey];
        delete process.env[newFilterEnvKey];
        fs.rmSync(tempDirectory, { recursive: true, force: true });
        jest.restoreAllMocks();
    });

    test.each([
        ['false', 'true'],
        ['true', 'false'],
    ])('migrates the boolean environment value %s to %s', (oldValue, newValue) => {
        process.env[oldEnvKey] = oldValue;

        addMissingConfigValues(configPath);

        expect(process.env[newEnvKey]).toBe(newValue);
        expect(process.env[oldEnvKey]).toBeUndefined();
    });

    const readConfig = () => yaml.parse(fs.readFileSync(configPath, 'utf8'));

    test.each([false, true])('moves privateAddressWhitelist.enabled: %p to mode auto', (oldValue) => {
        fs.writeFileSync(configPath, yaml.stringify({ privateAddressWhitelist: { enabled: oldValue } }));

        addMissingConfigValues(configPath);

        const config = readConfig();
        expect(config.privateAddressWhitelist.mode).toBe('auto');
        expect(config.privateAddressWhitelist).not.toHaveProperty('enabled');
    });

    test('keeps an explicit private request filter mode on later runs', () => {
        fs.writeFileSync(configPath, yaml.stringify({ privateAddressWhitelist: { enabled: true } }));
        addMissingConfigValues(configPath);

        const config = readConfig();
        config.privateAddressWhitelist.mode = false;
        fs.writeFileSync(configPath, yaml.stringify(config));
        addMissingConfigValues(configPath);

        expect(readConfig().privateAddressWhitelist.mode).toBe(false);
    });

    test('adds mode auto to a config without the private request filter section', () => {
        addMissingConfigValues(configPath);

        expect(readConfig().privateAddressWhitelist.mode).toBe('auto');
    });

    test.each(['false', 'true'])('keeps the private request filter environment value %s under the new key', (value) => {
        process.env[oldFilterEnvKey] = value;

        addMissingConfigValues(configPath);

        expect(process.env[newFilterEnvKey]).toBe(value);
        expect(process.env[oldFilterEnvKey]).toBeUndefined();
    });
});
