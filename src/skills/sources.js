import { createHash } from 'node:crypto';
import path from 'node:path';
import fetch from 'node-fetch';
import { createAgentSelector } from '../private-request-filter.js';
import { checkPath, isArchive, MAX_UNPACKED_SIZE, unpack } from './archives.js';
import { SKILL_FILE, SkillError } from './skill-file.js';

/** @typedef {import('./archives.js').PackageFiles} PackageFiles */

/**
 * @typedef {object} WebPackage Files that were loaded from a web address.
 * @property {PackageFiles} files The files
 * @property {string} version What identifies this state of the files, for example the commit
 * @property {string} root Folder in the files that the address points to, empty for all of them
 * @property {string} note What the user should know about the result
 */

const DOWNLOAD_TIMEOUT = 2 * 60 * 1000;
const MAX_DOWNLOAD_SIZE = 100 * 1024 * 1024;
const MAX_DOWNLOADS = 1000;
const MAX_LISTED_SKILLS = 500;
const INDEX_SCHEMA = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json';
const INDEX_PATHS = ['/.well-known/agent-skills/index.json', '/.well-known/skills/index.json'];
const COMMIT = /^[0-9a-f]{40}$/;

const getDigest = data => createHash('sha256').update(data).digest('hex');
const describeHost = url => new URL(url).host;

/**
 * @callback Download Loads something from the web.
 * @param {string|URL} url Address
 * @param {{headers?: Record<string, string>, optional?: boolean}} [options] Headers to send, and whether a missing file is fine
 * @returns {Promise<{data: Buffer, type: string}|null>} Content, or null if it is not there
 */

/**
 * Creates what loads everything for one address that the user entered. All downloads together have a limit.
 * @param {URL} address The address. A website cannot lead into the private network, see createAgentSelector().
 * @returns {Download} Loads something
 */
function createDownload(address) {
    const agent = createAgentSelector(address);
    let remainingSize = MAX_DOWNLOAD_SIZE;
    let remainingCount = MAX_DOWNLOADS;
    return async (url, options) => {
        if (remainingSize <= 0 || remainingCount-- <= 0) {
            throw new SkillError('The download is too large.');
        }
        const result = await download(url, agent, remainingSize, options);
        remainingSize -= result?.data.length ?? 0;
        return result;
    };
}

/**
 * @param {string|URL} url Address
 * @param {ReturnType<typeof createAgentSelector>} agent Gets the agent for an address
 * @param {number} size How much may be loaded
 * @param {{headers?: Record<string, string>, optional?: boolean}} [options] Headers to send, and whether a missing file is fine
 * @returns {Promise<{data: Buffer, type: string}|null>} Content, or null if it is not there
 */
async function download(url, agent, size, { headers = {}, optional = false } = {}) {
    let response;
    let data;
    try {
        response = await fetch(url, { headers: { 'User-Agent': 'SillyTavern', ...headers }, signal: /** @type {any} */ (AbortSignal.timeout(DOWNLOAD_TIMEOUT)), size, agent });
        data = Buffer.from(await response.arrayBuffer());
    } catch (error) {
        if (error.type === 'max-size') {
            throw new SkillError('The download is too large.');
        }
        throw new SkillError(`${describeHost(String(url))} cannot be reached: ${error.message}`);
    }
    if (response.ok) {
        return { data, type: response.headers.get('content-type') ?? '' };
    }
    if (optional && [400, 403, 404, 410, 422].includes(response.status)) {
        return null;
    }
    if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
        throw new SkillError(`${describeHost(String(url))} gets too many requests right now. Try again later.`);
    }
    throw new SkillError(response.status === 404
        ? 'There is nothing at this address, or it is not public.'
        : `${describeHost(String(url))} answered with the error ${response.status}.`);
}

/**
 * Finds the repository folder that an address of GitHub shows.
 * @param {URL} url Address
 * @returns {{repository: string, rest: string[], isFile: boolean}|null} Repository, and the branch together with the path, or null if it is something else
 */
function parseGitHubUrl(url) {
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const [owner, name = '', kind, ...rest] = parts;
    const repository = `${owner}/${name.replace(/\.git$/, '')}`;
    if (url.hostname === 'raw.githubusercontent.com' && parts.length > 3) {
        const branch = kind === 'refs' && rest[0] === 'heads' ? rest.slice(1) : [kind, ...rest];
        return { repository, rest: branch, isFile: true };
    }
    if (!['github.com', 'www.github.com'].includes(url.hostname) || !name) {
        return null;
    }
    if (!kind) {
        return { repository, rest: [], isFile: false };
    }
    return ['tree', 'blob'].includes(kind) ? { repository, rest, isFile: kind === 'blob' } : null;
}

/**
 * Loads a folder of a GitHub repository, at the commit that is there now.
 * @param {{repository: string, rest: string[], isFile: boolean}} source What to load
 * @param {Download} download Loads something
 * @returns {Promise<WebPackage>} Files
 */
async function loadFromGitHub({ repository, rest, isFile }, download) {
    // The name of a branch can have slashes too, and nothing in the address tells where it ends
    let commit = '';
    let folder = [];
    for (let length = Math.min(rest.length, 1); length <= rest.length && !commit; length++) {
        const branch = rest.slice(0, length).join('/') || 'HEAD';
        const answer = await download(`https://api.github.com/repos/${repository}/commits/${encodeURIComponent(branch)}`, { headers: { Accept: 'application/vnd.github.sha' }, optional: true });
        const text = answer?.data.toString('utf8').trim() ?? '';
        if (COMMIT.test(text)) {
            commit = text;
            folder = rest.slice(length);
        }
    }
    if (!commit) {
        throw new SkillError('This repository or branch does not exist, or it is not public.');
    }
    const { data } = await download(`https://codeload.github.com/${repository}/zip/${commit}`);
    return { files: withoutTopFolder(await unpack(data)), version: commit, root: (isFile ? folder.slice(0, -1) : folder).join('/'), note: '' };
}

/**
 * Removes the folder that all files are in. Repositories are packed like this.
 * @param {PackageFiles} files Files
 * @returns {PackageFiles} Files
 */
function withoutTopFolder(files) {
    const [top] = files.keys().next().value?.split('/') ?? [];
    return [...files.keys()].every(name => name.startsWith(`${top}/`))
        ? new Map([...files].map(([name, data]) => [name.slice(top.length + 1), data]))
        : files;
}

/**
 * Loads the skills that a website offers in its index.
 * @param {URL} url Address of the website or its index
 * @param {Download} download Loads something
 * @returns {Promise<WebPackage|null>} Files, or null if there is no index
 */
async function loadFromIndex(url, download) {
    const addresses = url.pathname.endsWith('/index.json') ? [url] : INDEX_PATHS.map(path => new URL(path, url));
    for (const address of addresses) {
        const answer = await download(address, { optional: true });
        const index = answer && parseJson(answer.data);
        if (!Array.isArray(index?.skills)) {
            continue;
        }
        if (index.$schema !== undefined && index.$schema !== INDEX_SCHEMA) {
            throw new SkillError('This website offers its skills in a newer format that SillyTavern does not know.');
        }
        const files = new Map();
        const skipped = [];
        let size = 0;
        for (const skill of index.skills.slice(0, MAX_LISTED_SKILLS)) {
            try {
                const content = index.$schema ? await loadIndexedSkill(skill, address, download) : await loadListedSkill(skill, address, download);
                content.forEach((data, name) => files.set(`${getFolderName(skill.name)}/${name}`, data));
                size += [...content.values()].reduce((sum, data) => sum + data.length, 0);
            } catch (error) {
                skipped.push(`${skill?.name}: ${error.message}`);
            }
            if (size > MAX_UNPACKED_SIZE) {
                throw new SkillError('The skills of this website are too large together.');
            }
        }
        if (!files.size) {
            throw new SkillError(`None of the skills of this website can be used. ${skipped.join(' ')}`);
        }
        return { files, version: getDigest(answer.data), root: '', note: skipped.join('\n') };
    }
    return null;
}

/**
 * @param {Buffer} data Data
 * @returns {any} Parsed JSON, or null
 */
function parseJson(data) {
    try {
        return JSON.parse(data.toString('utf8'));
    } catch {
        return null;
    }
}

/**
 * Loads a skill of an index in the current format.
 * @param {{type: string, url: string, digest: string}} skill Entry of the index
 * @param {URL} base Address of the index
 * @param {Download} download Loads something
 * @returns {Promise<PackageFiles>} Files of the skill
 */
async function loadIndexedSkill({ type, url, digest }, base, download) {
    if (!['skill-md', 'archive'].includes(type)) {
        throw new SkillError(`The type "${type}" is not known.`);
    }
    const { data } = await download(new URL(url, base));
    if (digest !== `sha256:${getDigest(data)}`) {
        throw new SkillError('The downloaded file is not the one the website announced.');
    }
    return type === 'archive' ? unpack(data) : new Map([[SKILL_FILE, data]]);
}

/**
 * Loads a skill of an index in the first format, which only lists the names of the files.
 * @param {{name: string, files: string[]}} skill Entry of the index
 * @param {URL} base Address of the index
 * @param {Download} download Loads something
 * @returns {Promise<PackageFiles>} Files of the skill
 */
async function loadListedSkill({ name, files }, base, download) {
    const content = new Map();
    for (const file of Array.isArray(files) ? files : [SKILL_FILE]) {
        const filePath = checkPath(String(file));
        const address = new URL(`${encodeURIComponent(name)}/${filePath.split('/').map(encodeURIComponent).join('/')}`, base);
        if (address.origin !== base.origin) {
            throw new SkillError(`The address of a file is not allowed: ${file}`);
        }
        content.set(filePath, (await download(address)).data);
    }
    return content;
}

/**
 * Makes a name that can be used for a folder.
 * @param {string} name Name
 * @returns {string} Name of the folder
 */
export function getFolderName(name) {
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'skill';
}

/**
 * Loads the files of a package or a single SKILL.md.
 * @param {Buffer} data Content of the file
 * @returns {Promise<{files: PackageFiles, isSingleFile: boolean}|null>} Files, or null if it is something else
 */
export async function readPackage(data) {
    if (isArchive(data)) {
        return { files: await unpack(data), isSingleFile: false };
    }
    return /^\uFEFF?\s*---\s/.test(data.subarray(0, 200).toString('utf8')) ? { files: new Map([[SKILL_FILE, data]]), isSingleFile: true } : null;
}

/**
 * Loads skills from a web address: a GitHub repository or a folder of it, a ZIP or .tar.gz, a website that offers skills, or a single SKILL.md.
 * @param {string} address Address that the user entered
 * @returns {Promise<WebPackage>} Files
 */
export async function loadFromWeb(address) {
    const url = URL.canParse(address) ? new URL(address) : null;
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
        throw new SkillError('Enter a web address that starts with https://');
    }
    if (url.username || url.password) {
        throw new SkillError('The address must not have a password in it. Only public addresses work.');
    }
    const download = createDownload(url);
    const repository = parseGitHubUrl(url);
    if (repository) {
        return loadFromGitHub(repository, download);
    }
    const isPage = !path.posix.extname(url.pathname) || url.pathname.endsWith('/index.json');
    const offered = isPage && await loadFromIndex(url, download);
    if (offered) {
        return offered;
    }
    const { data } = await download(url);
    const result = await readPackage(data);
    if (!result) {
        throw new SkillError(`There are no skills at this address. It can be a GitHub repository, a ZIP or .tar.gz, or a ${SKILL_FILE}.`);
    }
    return {
        files: result.files,
        version: getDigest(data),
        root: '',
        note: result.isSingleFile ? `This address is only the ${SKILL_FILE}. If the skill has more files, they are missing. Use the address of its repository or package to get all of them.` : '',
    };
}
