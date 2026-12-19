import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import tar from 'tar-stream';
import yauzl from 'yauzl';
import { SkillError } from './skill-file.js';

/**
 * Files of a package by their path. A path has forward slashes and never leaves the package.
 * @typedef {Map<string, Buffer>} PackageFiles
 */

const MAX_FILES = 5000;
export const MAX_UNPACKED_SIZE = 200 * 1024 * 1024;
const IGNORED = /(^|\/)(__MACOSX|\.git|\.DS_Store)(\/|$)/;
const LINK_TYPE = 0o120000;
const FILE_TYPE_MASK = 0o170000;

const isZip = data => data.subarray(0, 2).toString('latin1') === 'PK';
const isGzip = data => data[0] === 0x1f && data[1] === 0x8b;

/**
 * Whether the data looks like a package.
 * @param {Buffer} data Data
 * @returns {boolean} Whether it is a ZIP or a .tar.gz
 */
export function isArchive(data) {
    return isZip(data) || isGzip(data);
}

/**
 * Checks the path of a file in a package.
 * @param {string} name Path as it is in the package
 * @returns {string} The path with forward slashes
 */
export function checkPath(name) {
    const path = name.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
    const parts = path.split('/');
    // A colon would be a drive or a hidden stream on Windows
    if (!path || path.includes('\0') || path.includes(':') || path.startsWith('/') || parts.some(part => !part || part === '.' || part === '..')) {
        throw new SkillError(`The package has a file with an address that is not allowed: ${name}`);
    }
    return path;
}

/** Collects the files of a package, and stops when there is too much. */
class FileCollector {
    /** @type {PackageFiles} */
    files = new Map();
    #names = new Set();
    #size = 0;

    /**
     * @param {string} name Path in the package
     * @param {number} size Size that the package names. Both formats give no more than that.
     * @param {() => AsyncIterable<Buffer>|Promise<AsyncIterable<Buffer>>} open Opens the content
     */
    async add(name, size, open) {
        const path = checkPath(name);
        this.#size += size;
        if (this.#size > MAX_UNPACKED_SIZE) {
            throw new SkillError('The package is too large.');
        }
        const chunks = [];
        for await (const chunk of await open()) {
            chunks.push(chunk);
        }
        if (IGNORED.test(path)) {
            return;
        }
        // They would overwrite each other on some computers
        if (this.#names.has(path.toLowerCase())) {
            throw new SkillError(`The package has two files with the same name: ${path}`);
        }
        this.#names.add(path.toLowerCase());
        this.files.set(path, Buffer.concat(chunks));
        if (this.files.size > MAX_FILES) {
            throw new SkillError('The package has too many files.');
        }
    }
}

/**
 * @param {Buffer} data The ZIP
 * @returns {Promise<PackageFiles>} Its files
 */
async function unpackZip(data) {
    const collector = new FileCollector();
    const zip = await promisify(yauzl.fromBuffer)(data, { lazyEntries: true });
    const openFile = promisify(zip.openReadStream.bind(zip));
    for (let i = 0; i < zip.entryCount; i++) {
        const next = once(zip, 'entry');
        zip.readEntry();
        const [entry] = await next;
        const isLink = ((entry.externalFileAttributes >>> 16) & FILE_TYPE_MASK) === LINK_TYPE;
        if (isLink || entry.fileName.endsWith('/')) {
            continue;
        }
        await collector.add(entry.fileName, entry.uncompressedSize, () => openFile(entry));
    }
    return collector.files;
}

/**
 * @param {Buffer} data The .tar.gz
 * @returns {Promise<PackageFiles>} Its files
 */
async function unpackTar(data) {
    const collector = new FileCollector();
    const extract = tar.extract();
    await new Promise((resolve, reject) => {
        extract.on('entry', (header, content, next) => {
            const isFile = header.type === 'file';
            isFile || content.resume();
            (isFile ? collector.add(header.name, header.size, () => content) : Promise.resolve()).then(() => next(), error => {
                reject(error);
                extract.destroy();
            });
        });
        pipeline(Readable.from([data]), createGunzip(), extract).then(() => resolve(), reject);
    });
    return collector.files;
}

/**
 * Unpacks a package. Links to other files are left out.
 * @param {Buffer} data ZIP or .tar.gz
 * @returns {Promise<PackageFiles>} Its files
 */
export async function unpack(data) {
    try {
        return isZip(data) ? await unpackZip(data) : await unpackTar(data);
    } catch (error) {
        if (error instanceof SkillError) {
            throw error;
        }
        throw new SkillError(`The package cannot be read: ${error.message}`);
    }
}
