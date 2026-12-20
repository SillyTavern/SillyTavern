import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import mime from 'mime-types';
import { readOwnScript, runScript } from '../skills/scripts.js';
import { parseSkillFile, SKILL_FILE, SkillError } from '../skills/skill-file.js';
import { loadFromWeb, readPackage } from '../skills/sources.js';
import { findSkillFolders, getSnapshot, listFiles, resolveInside, SkillStore } from '../skills/store.js';
import { clientRelativePath, getConfigValue } from '../util.js';

/**
 * Skills that were found and wait for the user to pick some of them.
 * @typedef {object} FoundSkills
 * @property {string} handle Handle of the user
 * @property {string} token Identifies the search
 * @property {import('../skills/archives.js').PackageFiles} [files] Files of a package
 * @property {string} [folder] Folder on this computer
 * @property {{url: string, version: string}} [source] Where the package is from
 * @property {NodeJS.Timeout} timer Forgets them after some time
 */

export const router = express.Router();

const allowScripts = !!getConfigValue('skills.allowScripts', false, 'boolean');
const allowFolders = !!getConfigValue('skills.allowFolders', true, 'boolean');
const SEARCH_LIFETIME = 15 * 60 * 1000;
const TEXT_PAGE_LENGTH = 20 * 1000;
const IMAGE = /^image\/(png|jpeg|webp|gif)$/;
const NO_SCRIPTS = 'Scripts are turned off. An admin can allow them with skills.allowScripts in config.yaml.';
const NOT_CONTINUED = 'This took too long. Look for the skills again.';

/**
 * Last search of every user.
 * @type {Map<string, FoundSkills>}
 */
const searches = new Map();

const canRunScripts = request => allowScripts && !!request.user.profile.admin;
const canUseFolders = request => allowFolders && !!request.user.profile.admin;

/**
 * Creates a route handler that answers problems with a message for the user.
 * @param {(context: {request: import('express').Request, response: import('express').Response, store: SkillStore}) => Promise<any>} action What the route does, returns the answer
 * @returns {import('express').RequestHandler} Route handler
 */
function handle(action) {
    return async (request, response) => {
        try {
            const result = await action({ request, response, store: new SkillStore(request.user.directories) });
            return response.destroyed ? undefined : response.json(result ?? {});
        } catch (error) {
            if (response.destroyed) {
                return;
            }
            if (error instanceof SkillError) {
                return response.status(400).json({ error: error.message });
            }
            console.error('Skill request failed:', error);
            return response.status(500).json({ error: 'Something went wrong. See the server console for details.' });
        }
    };
}

/** @param {string} handle Handle of the user whose search is forgotten */
function forgetSearch(handle) {
    clearTimeout(searches.get(handle)?.timer);
    searches.delete(handle);
}

/**
 * Looks for skills at the place the user named.
 * @param {import('express').Request} request Request with an uploaded file, a folder or an address
 * @returns {Promise<{names: string[], read: (name: string) => string, root: string, note: string, files?: import('../skills/archives.js').PackageFiles, folder?: string, source?: {url: string, version: string}}>} Files
 */
async function search(request) {
    if (request.file) {
        const data = await fs.promises.readFile(request.file.path);
        const result = await readPackage(data);
        if (!result) {
            throw new SkillError(`This file is not a skill. Supported: ZIP, .tar.gz or ${SKILL_FILE}.`);
        }
        return getPackageSearch({ files: result.files, version: createHash('sha256').update(data).digest('hex'), root: '', note: '' }, '');
    }

    const address = String(request.body.address ?? '').trim();
    if (!path.isAbsolute(address)) {
        return getPackageSearch(await loadFromWeb(address), address);
    }
    if (!canUseFolders(request)) {
        throw new SkillError('Adding folders of the SillyTavern server requires an admin account and skills.allowFolders in config.yaml.');
    }
    if (!fs.statSync(address, { throwIfNoEntry: false })?.isDirectory()) {
        throw new SkillError('Folder not found on the SillyTavern server.');
    }
    const folder = path.resolve(address);
    const names = listFiles(folder).map(file => file.path);
    return { names, read: name => fs.readFileSync(resolveInside(folder, name), 'utf8'), root: '', note: '', folder };
}

/**
 * @param {import('../skills/sources.js').WebPackage} content Files of a package
 * @param {string} url Where it is from, empty for an upload
 * @returns {Awaited<ReturnType<typeof search>>} Files
 */
function getPackageSearch({ files, version, root, note }, url) {
    return { names: [...files.keys()], read: name => files.get(name).toString('utf8'), root, note, files, source: { url, version } };
}

router.post('/list', handle(async ({ request, store }) => ({
    canRunScripts: canRunScripts(request),
    canUseFolders: canUseFolders(request),
    skills: store.list().map(skill => store.describe(skill, canRunScripts(request))),
})));

router.post('/find', handle(async ({ request }) => {
    const { handle } = request.user.profile;
    const { names, read, root, note, ...found } = await search(request);
    const roots = findSkillFolders(names.filter(name => !root || name.startsWith(`${root}/`)));
    if (!roots.length) {
        throw new SkillError(`No ${SKILL_FILE} found at this location.`);
    }
    const skills = roots.map(root => {
        const files = names.filter(name => !root || name.startsWith(`${root}/`)).length;
        try {
            const { description } = parseSkillFile(read(root ? `${root}/${SKILL_FILE}` : SKILL_FILE), root.split('/').pop());
            return { root, files, ...description };
        } catch (error) {
            return { root, files, name: root || SKILL_FILE, description: '', problems: [], error: error.message };
        }
    });

    forgetSearch(handle);
    const token = randomUUID();
    searches.set(handle, { ...found, handle, token, timer: setTimeout(() => forgetSearch(handle), SEARCH_LIFETIME).unref() });
    // A folder on this computer belongs to the user. Everything else was made somewhere else.
    return { token, skills, note, needsPermission: !found.folder };
}));

router.post('/install', handle(async ({ request, store }) => {
    const { handle } = request.user.profile;
    const found = searches.get(handle);
    const roots = Array.isArray(request.body.roots) ? request.body.roots.map(String) : [];
    if (found?.token !== request.body.token) {
        throw new SkillError(NOT_CONTINUED);
    }
    if (!found.folder && request.body.isAllowed !== true) {
        throw new SkillError('The user has to allow skills from outside before they are added.');
    }
    const ids = found.folder ? store.link(found.folder, roots) : store.install(found.files, roots, found.source);
    forgetSearch(handle);
    return { ids };
}));

router.post('/write', handle(async ({ request, store }) => {
    const { id, name, description, instructions } = request.body;
    return { id: store.write(String(id ?? ''), { name, description, instructions }) };
}));

router.post('/update', handle(async ({ request, store }) => {
    const { id, source } = store.get(request.body.id);
    if (!source?.url) {
        throw new SkillError('This skill has no web address to update it from.');
    }
    const { files, version } = await loadFromWeb(source.url);
    if (version === source.version) {
        return { isUpdated: false };
    }
    store.update(id, files, version);
    return { isUpdated: true };
}));

router.post('/restore', handle(async ({ request, store }) => store.restore(request.body.id)));

router.post('/remove', handle(async ({ request, store }) => store.remove(request.body.id)));

router.post('/load', handle(async ({ request, store }) => {
    const skill = store.get(request.body.id);
    const description = store.describe(skill);
    if (description.error) {
        throw new SkillError(description.error);
    }
    const { instructions } = parseSkillFile(fs.readFileSync(resolveInside(skill.folder, SKILL_FILE), 'utf8'), description.folderName);
    return { ...description, instructions };
}));

router.post('/read', handle(async ({ request, store }) => {
    const { directories } = request.user;
    const { folder } = store.get(request.body.id);
    if (request.body.snapshot && request.body.snapshot !== getSnapshot(listFiles(folder))) {
        return { kind: 'changed' };
    }
    const name = String(request.body.path ?? '');
    const file = resolveInside(folder, name);
    const data = await fs.promises.readFile(file);
    const type = mime.lookup(file) || '';
    if (IMAGE.test(type)) {
        // Named after its content, so that reading it again does not fill the folder
        const target = path.join(directories.userImages, 'skills', `${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${mime.extension(type)}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data);
        return { kind: 'image', url: clientRelativePath(directories.root, target) };
    }
    if (data.subarray(0, 8000).includes(0)) {
        return { kind: 'binary', size: data.length };
    }
    const text = data.toString('utf8');
    const start = Math.min(Math.max(Number(request.body.start) || 0, 0), text.length);
    const end = start + TEXT_PAGE_LENGTH;
    return { kind: 'text', text: text.slice(start, end), next: end < text.length ? end : null, length: text.length };
}));

router.post('/own-script', handle(async ({ request }) => {
    if (!canRunScripts(request)) {
        throw new SkillError(NO_SCRIPTS);
    }
    const { workspace, script } = request.body;
    return { text: readOwnScript(request.user.profile.handle, String(workspace), String(script ?? '')) };
}));

router.post('/run', handle(async ({ request, response, store }) => {
    if (!canRunScripts(request)) {
        throw new SkillError(NO_SCRIPTS);
    }
    const { id, revision, script, isOwnCode, args, files, attachments, workspace } = request.body;
    const controller = new AbortController();
    // Stop closes the request of the browser
    response.once('close', () => response.writableFinished || controller.abort());
    return runScript({
        folder: store.get(id).folder,
        revision: String(revision),
        script: String(script ?? ''),
        isOwnCode: !!isOwnCode,
        args: Array.isArray(args) ? args : [],
        files: typeof files === 'object' && files ? files : {},
        attachments: Array.isArray(attachments) ? attachments : [],
        workspace: String(workspace),
    }, { handle: request.user.profile.handle, directories: request.user.directories, signal: controller.signal });
}));
