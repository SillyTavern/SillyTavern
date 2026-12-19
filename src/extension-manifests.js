import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIRECTORIES } from './constants.js';
import { tryParse } from './util.js';

/**
 * @typedef {object} ExtensionManifest
 * @property {string} extension Name of the extension, as in its address: "third-party/Harbour" or "gallery"
 * @property {string} folder Absolute path of its folder
 * @property {Record<string, any>} manifest Content of its manifest
 */

/**
 * Lists the extensions that a user has, also those that are turned off.
 * @param {import('./users.js').UserDirectoryList} directories Directories of the user
 * @returns {ExtensionManifest[]} Extensions
 */
export function listExtensionManifests(directories) {
    /** @type {Map<string, ExtensionManifest>} */
    const extensions = new Map();
    for (const [parent, prefix] of [
        [PUBLIC_DIRECTORIES.extensions, ''],
        [directories.extensions, 'third-party/'],
        [PUBLIC_DIRECTORIES.globalExtensions, 'third-party/'],
    ]) {
        for (const name of fs.existsSync(parent) ? fs.readdirSync(parent) : []) {
            const extension = prefix + name;
            const folder = path.resolve(parent, name);
            const file = path.join(folder, 'manifest.json');
            if (!extensions.has(extension) && fs.existsSync(file)) {
                extensions.set(extension, { extension, folder, manifest: tryParse(fs.readFileSync(file, 'utf8')) ?? {} });
            }
        }
    }
    return [...extensions.values()];
}
