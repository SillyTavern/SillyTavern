import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import _ from 'lodash';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { tryParse, isPathUnderParent } from '../util.js';

/**
 * Bounded LRU cache for serialized World Info files. A single lorebook can be
 * several megabytes, so eviction is based on total bytes, not entry count.
 */
class WorldInfoJsonCache {
    /** @param {number} maxBytes Maximum total bytes across all entries */
    constructor(maxBytes) {
        this.maxBytes = maxBytes;
        this.currentBytes = 0;
        /** @type {Map<string, {mtimeMs: number, size: number, json: string, bytes: number}>} */
        this.map = new Map();
    }

    /** @param {string} key @returns {object|undefined} */
    get(key) {
        const entry = this.map.get(key);
        if (!entry) {
            return undefined;
        }
        // Refresh recency by re-inserting at the end of the Map.
        this.map.delete(key);
        this.map.set(key, entry);
        return entry;
    }

    /** @param {string} key @param {object} value @param {number} bytes */
    set(key, value, bytes) {
        if (!Number.isFinite(bytes) || bytes < 0) {
            bytes = 0;
        }
        if (this.map.has(key)) {
            this.currentBytes -= this.map.get(key).bytes;
            this.map.delete(key);
        }
        // An entry larger than the whole budget is not cached at all.
        if (bytes > this.maxBytes) {
            return;
        }
        while (this.currentBytes + bytes > this.maxBytes && this.map.size > 0) {
            const oldestKey = this.map.keys().next().value;
            this.currentBytes -= this.map.get(oldestKey).bytes;
            this.map.delete(oldestKey);
        }
        this.map.set(key, { ...value, bytes });
        this.currentBytes += bytes;
    }

    /** @param {string} key */
    delete(key) {
        const entry = this.map.get(key);
        if (!entry) {
            return;
        }
        this.map.delete(key);
        this.currentBytes -= entry.bytes;
    }
}

const worldInfoJsonCache = new WorldInfoJsonCache(64 * 1024 * 1024);

/**
 * Cache of the World Info list metadata keyed by path, invalidated by mtime/size.
 * @type {Map<string, {mtimeMs: number, size: number, data: object}>}
 */
const worldInfoListCache = new Map();
const WORLD_INFO_CACHE_MAX_ENTRIES = 100;

/**
 * Reads a World Info file and returns its contents
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {string} worldInfoName Name of the World Info file
 * @param {boolean} allowDummy If true, returns an empty object if the file doesn't exist
 * @returns {object} World Info file contents
 */
export function readWorldInfoFile(directories, worldInfoName, allowDummy) {
    const dummyObject = allowDummy ? { entries: {} } : null;

    if (!worldInfoName) {
        return dummyObject;
    }

    const filename = sanitize(`${worldInfoName}.json`);
    const pathToWorldInfo = path.join(directories.worlds, filename);

    if (!fs.existsSync(pathToWorldInfo)) {
        console.error(`World info file ${filename} doesn't exist.`);
        return dummyObject;
    }

    const worldInfoText = fs.readFileSync(pathToWorldInfo, 'utf8');
    const worldInfo = JSON.parse(worldInfoText);
    return worldInfo;
}

export const router = express.Router();

router.post('/list', async (request, response) => {
    try {
        const data = [];
        const jsonFiles = (await fs.promises.readdir(request.user.directories.worlds, { withFileTypes: true }))
            .filter((file) => file.isFile() && path.extname(file.name).toLowerCase() === '.json')
            .sort((a, b) => a.name.localeCompare(b.name));

        for (const file of jsonFiles) {
            try {
                const filePath = path.join(request.user.directories.worlds, file.name);
                const fileStat = await fs.promises.stat(filePath);
                const cached = worldInfoListCache.get(filePath);

                let fileData;
                if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
                    fileData = cached.data;
                } else {
                    const fileContents = await fs.promises.readFile(filePath, 'utf8');
                    const fileContentsParsed = tryParse(fileContents) || {};
                    const fileExtensions = fileContentsParsed?.extensions || {};
                    const fileNameWithoutExt = path.parse(file.name).name;
                    fileData = {
                        file_id: fileNameWithoutExt,
                        name: fileContentsParsed?.name || fileNameWithoutExt,
                        extensions: _.isObjectLike(fileExtensions) ? fileExtensions : {},
                    };

                    if (worldInfoListCache.size >= WORLD_INFO_CACHE_MAX_ENTRIES) {
                        worldInfoListCache.clear();
                    }
                    worldInfoListCache.set(filePath, { mtimeMs: fileStat.mtimeMs, size: fileStat.size, data: fileData });
                }

                data.push({ ...fileData });
            } catch (err) {
                console.warn(`Error reading or parsing World Info file ${file.name}:`, err);
            }
        }

        return response.send(data);
    } catch (err) {
        console.error('Error reading World Info directory:', err);
        return response.sendStatus(500);
    }
});

router.post('/get', async (request, response) => {
    if (!request.body?.name) {
        return response.sendStatus(400);
    }

    const filename = sanitize(`${request.body.name}.json`);
    const filePath = path.join(request.user.directories.worlds, filename);

    try {
        const fileStat = await fs.promises.stat(filePath);
        const cached = worldInfoJsonCache.get(filePath);

        if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
            return response.type('json').send(cached.json);
        }

        // Read asynchronously so a large world info file (several MB) never blocks
        // the event loop for other requests while it is parsed.
        const worldInfoText = await fs.promises.readFile(filePath, 'utf8');
        const file = JSON.parse(worldInfoText);
        const json = JSON.stringify(file);

        worldInfoJsonCache.set(filePath, { mtimeMs: fileStat.mtimeMs, size: fileStat.size, json }, Buffer.byteLength(json));

        return response.type('json').send(json);
    } catch (error) {
        if (error?.code === 'ENOENT') {
            // Drop any stale cache entry for a file that no longer exists.
            worldInfoJsonCache.delete(filePath);
            console.error(`World info file ${filename} doesn't exist.`);
            return response.type('json').send({ entries: {} });
        }

        console.error('Error reading World Info file:', error);
        return response.sendStatus(500);
    }
});

router.post('/delete', (request, response) => {
    if (!request.body?.name) {
        return response.sendStatus(400);
    }

    const worldInfoName = request.body.name;
    const filename = sanitize(`${worldInfoName}.json`);
    const pathToWorldInfo = path.join(request.user.directories.worlds, filename);

    // Defense in depth: never delete a file that resolves outside the worlds directory.
    // sanitize() strips path separators, but this guarantees a stray config/settings file
    // can never be removed by a crafted name.
    if (!isPathUnderParent(request.user.directories.worlds, pathToWorldInfo)) {
        console.warn('World info delete: refused path outside worlds directory:', pathToWorldInfo);
        return response.sendStatus(400);
    }

    if (!fs.existsSync(pathToWorldInfo)) {
        throw new Error(`World info file ${filename} doesn't exist.`);
    }

    fs.unlinkSync(pathToWorldInfo);

    return response.sendStatus(200);
});

router.post('/import', (request, response) => {
    if (!request.file) return response.sendStatus(400);

    const filename = `${path.parse(sanitize(request.file.originalname)).name}.json`;

    let fileContents = null;

    if (request.body.convertedData) {
        fileContents = request.body.convertedData;
    } else {
        const pathToUpload = path.join(request.file.destination, request.file.filename);
        fileContents = fs.readFileSync(pathToUpload, 'utf8');
        fs.unlinkSync(pathToUpload);
    }

    try {
        const worldContent = JSON.parse(fileContents);
        if (!('entries' in worldContent)) {
            throw new Error('File must contain a world info entries list');
        }
    } catch (err) {
        return response.status(400).send('Is not a valid world info file');
    }

    const pathToNewFile = path.join(request.user.directories.worlds, filename);
    const worldName = path.parse(pathToNewFile).name;

    if (!worldName) {
        return response.status(400).send('World file must have a name');
    }

    writeFileAtomicSync(pathToNewFile, fileContents);
    return response.send({ name: worldName });
});

router.post('/edit', (request, response) => {
    if (!request.body) {
        return response.sendStatus(400);
    }

    if (!request.body.name) {
        return response.status(400).send('World file must have a name');
    }

    try {
        if (!('entries' in request.body.data)) {
            throw new Error('World info must contain an entries list');
        }
    } catch (err) {
        return response.status(400).send('Is not a valid world info file');
    }

    const filename = sanitize(`${request.body.name}.json`);
    const pathToFile = path.join(request.user.directories.worlds, filename);

    writeFileAtomicSync(pathToFile, JSON.stringify(request.body.data, null, 4));

    return response.send({ ok: true });
});
