import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { listExtensionManifests } from '../extension-manifests.js';
import { isPathUnderParent } from '../util.js';
import { createSkillFile, parseSkillFile, SKILL_FILE, SkillError } from './skill-file.js';
import { getFolderName } from './sources.js';

/** @typedef {import('./archives.js').PackageFiles} PackageFiles */

/**
 * @typedef {object} SkillSource Where an installed skill is from.
 * @property {string} url Web address, empty for an uploaded file
 * @property {string} root Folder of the skill in the package
 * @property {string} version What identifies the state of the package, for example a commit
 * @property {number} installedAt Time
 */

/**
 * @typedef {object} Skill
 * @property {string} id Unique id
 * @property {'own'|'linked'|'extension'} kind Copy that belongs to the user, folder somewhere else on the computer, or part of an extension
 * @property {string} folder Absolute path of its folder
 * @property {string} [extension] Extension it belongs to, with its folder
 * @property {SkillSource} [source] Where a copy is from
 * @property {boolean} [canRestore] Whether the state before the last update is still there
 */

const INDEX_FILE = 'skills.json';
const PREVIOUS_FOLDER = '.previous';
const STAGING_FOLDER = '.new';
const MAX_LISTED_FILES = 5000;
/** Files up to this size, and all of them together, count with their content for the revision of a skill. */
const MAX_HASHED_FILE = 1024 * 1024;
const MAX_HASHED_SIZE = 20 * 1024 * 1024;
const IGNORED_FOLDERS = ['.git', 'node_modules', '__pycache__', '.venv'];

/**
 * Finds the folders with a skill. A skill can have no other skills in it.
 * @param {string[]} names Paths of files with forward slashes
 * @returns {string[]} Folders, empty text for the top
 */
export function findSkillFolders(names) {
    const folders = names.filter(name => name.split('/').pop() === SKILL_FILE).map(name => name.split('/').slice(0, -1).join('/'))
        .sort((a, b) => a.length - b.length || a.localeCompare(b));
    const isInside = (folder, parent) => parent === '' || folder.startsWith(`${parent}/`);
    return folders.filter((folder, index) => !folders.slice(0, index).some(parent => isInside(folder, parent)));
}

/**
 * Lists the files in a folder. Links are left out.
 * @param {string} folder Absolute path
 * @returns {{path: string, size: number, time: number}[]} Files with paths relative to the folder
 */
export function listFiles(folder) {
    const files = [];
    const read = relative => {
        for (const entry of fs.readdirSync(path.join(folder, relative), { withFileTypes: true })) {
            const name = relative ? `${relative}/${entry.name}` : entry.name;
            if (files.length >= MAX_LISTED_FILES) {
                return;
            }
            if (entry.isDirectory() && !IGNORED_FOLDERS.includes(entry.name)) {
                read(name);
            } else if (entry.isFile()) {
                const { size, mtimeMs } = fs.statSync(path.join(folder, name));
                files.push({ path: name, size, time: mtimeMs });
            }
        }
    };
    read('');
    return files.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Identifies the state of the files of a skill, quickly and without reading them.
 * @param {ReturnType<typeof listFiles>} files Its files
 * @returns {string} Changes when a file changes
 */
export function getSnapshot(files) {
    return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

/**
 * Gets what identifies the current files of a skill. The user allows its scripts only for this state.
 * Very large files, and folders that are not listed, count with their sizes and times instead of their content.
 * @param {string} folder Absolute path of the skill
 * @returns {string} The same text as long as nothing changed
 */
export function getRevision(folder) {
    const hash = createHash('sha256');
    let hashedSize = 0;
    const read = (relative, isListed) => {
        const entries = fs.readdirSync(path.join(folder, relative), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1);
        for (const entry of entries) {
            const name = `${relative}/${entry.name}`;
            if (entry.isDirectory()) {
                entry.name !== '.git' && read(name, isListed && !IGNORED_FOLDERS.includes(entry.name));
                continue;
            }
            // Of a link, what it leads to counts
            const file = path.join(folder, name);
            const { size = 0, mtimeMs = 0 } = fs.statSync(file, { throwIfNoEntry: false }) ?? {};
            const isHashed = entry.isFile() && isListed && size <= MAX_HASHED_FILE && hashedSize + size <= MAX_HASHED_SIZE;
            hashedSize += isHashed ? size : 0;
            hash.update(JSON.stringify([name, size, isHashed ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : mtimeMs]));
        }
    };
    read('', true);
    return hash.digest('hex').slice(0, 32);
}

/**
 * Gets the real path of a file in a folder.
 * @param {string} folder Absolute path of the folder
 * @param {string} name Path of the file, relative to the folder
 * @returns {string} Absolute path
 */
export function resolveInside(folder, name) {
    const file = path.resolve(folder, String(name));
    // Compared without links, so that one cannot lead out of the folder
    const exists = isPathUnderParent(folder, file) && fs.existsSync(file);
    if (!exists || !isPathUnderParent(fs.realpathSync(folder), fs.realpathSync(file)) || !fs.statSync(file).isFile()) {
        throw new SkillError(`There is no file "${name}".`);
    }
    return file;
}

/** The skills of a user. */
export class SkillStore {
    #folder;
    #indexFile;
    #directories;

    /**
     * @param {import('../users.js').UserDirectoryList} directories Directories of the user
     */
    constructor(directories) {
        this.#folder = directories.skills;
        this.#indexFile = path.join(directories.root, INDEX_FILE);
        this.#directories = directories;
    }

    /** @returns {{sources: Record<string, SkillSource>, linked: {id: string, folder: string}[]}} What is not in the folders themselves */
    #readIndex() {
        const content = fs.existsSync(this.#indexFile) ? JSON.parse(fs.readFileSync(this.#indexFile, 'utf8')) : {};
        return { sources: content.sources ?? {}, linked: content.linked ?? [] };
    }

    /** @param {(index: ReturnType<SkillStore['#readIndex']>) => void} change Changes the content */
    #changeIndex(change) {
        const index = this.#readIndex();
        change(index);
        writeFileAtomicSync(this.#indexFile, JSON.stringify(index, null, 4));
    }

    /** @returns {Skill[]} Skills in the folder of the user, also those the user put there without SillyTavern */
    #listOwn() {
        if (!fs.existsSync(this.#folder)) {
            return [];
        }
        const { sources } = this.#readIndex();
        return fs.readdirSync(this.#folder, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && fs.existsSync(path.join(this.#folder, entry.name, SKILL_FILE)))
            .map(({ name }) => ({
                id: name,
                kind: 'own',
                folder: path.join(this.#folder, name),
                source: sources[name],
                canRestore: fs.existsSync(path.join(this.#folder, PREVIOUS_FOLDER, name)),
            }));
    }

    /** @returns {Skill[]} Skills that extensions name in their manifest */
    #listOfExtensions() {
        /** @type {Skill[]} */
        const skills = [];
        for (const { extension, folder: root, manifest } of listExtensionManifests(this.#directories)) {
            for (const folder of Array.isArray(manifest.skills) ? manifest.skills : []) {
                try {
                    const skillFile = resolveInside(root, `${folder}/${SKILL_FILE}`);
                    skills.push({ id: `${extension}/${folder}`, kind: 'extension', folder: path.dirname(skillFile), extension });
                } catch (error) {
                    console.warn(`A skill of the extension ${extension} cannot be used:`, error.message);
                }
            }
        }
        return skills;
    }

    /** @returns {Skill[]} All skills */
    list() {
        const linked = this.#readIndex().linked.map(({ id, folder }) => ({ id, kind: /** @type {const} */ ('linked'), folder }));
        return [...this.#listOwn(), ...linked, ...this.#listOfExtensions()];
    }

    /**
     * @param {string} id Id of a skill
     * @returns {Skill} The skill
     */
    get(id) {
        const skill = this.list().find(x => x.id === id);
        if (!skill) {
            throw new SkillError('This skill no longer exists.');
        }
        return skill;
    }

    /**
     * Describes a skill for the browser.
     * @param {Skill} skill The skill
     * @param {boolean} [hasRevision] Whether to add the revision. It is only needed for scripts, and takes a while for a skill with many files.
     * @returns {object} Description. With an error instead of a name and description if the skill cannot be used.
     */
    describe({ folder, ...skill }, hasRevision = false) {
        const base = { ...skill, folder: skill.kind === 'linked' ? folder : undefined, folderName: path.basename(folder) };
        try {
            const files = listFiles(folder);
            const { description } = parseSkillFile(fs.readFileSync(path.join(folder, SKILL_FILE), 'utf8'), path.basename(folder));
            return { ...base, ...description, revision: hasRevision ? getRevision(folder) : '', snapshot: getSnapshot(files), files: files.map(({ path, size }) => ({ path, size })) };
        } catch (error) {
            const message = error.code === 'ENOENT' ? 'The folder of this skill is not there.' : error.message;
            return { ...base, name: path.basename(folder), description: '', problems: [], files: [], revision: '', error: message };
        }
    }

    /**
     * Saves the files of a skill. What was there before can be restored once.
     * @param {string} id Name of the folder
     * @param {PackageFiles} files Files of the skill
     * @param {SkillSource} source Where it is from
     */
    #write(id, files, source) {
        const staging = path.join(this.#folder, STAGING_FOLDER, randomUUID());
        const target = path.join(this.#folder, id);
        const previous = path.join(this.#folder, PREVIOUS_FOLDER, id);
        try {
            for (const [name, data] of files) {
                const file = path.join(staging, name);
                if (!isPathUnderParent(staging, file)) {
                    throw new SkillError(`The address of a file is not allowed: ${name}`);
                }
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, data);
            }
            if (fs.existsSync(target)) {
                fs.rmSync(previous, { recursive: true, force: true });
                fs.mkdirSync(path.dirname(previous), { recursive: true });
                fs.renameSync(target, previous);
            }
            try {
                fs.renameSync(staging, target);
            } catch (error) {
                fs.existsSync(previous) && !fs.existsSync(target) && fs.renameSync(previous, target);
                throw error;
            }
        } finally {
            fs.rmSync(staging, { recursive: true, force: true });
        }
        this.#changeIndex(index => index.sources[id] = source);
    }

    /**
     * Installs skills of a package.
     * @param {PackageFiles} files Files of the package
     * @param {string[]} roots Folders of the skills to install
     * @param {{url: string, version: string}} source Where the package is from
     * @returns {string[]} Ids of the skills
     */
    install(files, roots, { url, version }) {
        const found = findSkillFolders([...files.keys()]);
        return roots.map(root => {
            if (!found.includes(root)) {
                throw new SkillError(`There is no skill in the folder "${root}".`);
            }
            const content = getFilesOf(files, root);
            const { description: { name } } = parseSkillFile(content.get(SKILL_FILE).toString('utf8'), root.split('/').pop());
            const base = getFolderName(name);
            let id = base;
            for (let i = 2; fs.existsSync(path.join(this.#folder, id)); i++) {
                id = `${base}-${i}`;
            }
            this.#write(id, content, { url, root, version, installedAt: Date.now() });
            return id;
        });
    }

    /**
     * Replaces an installed skill with another state of it.
     * @param {string} id Id of the skill
     * @param {PackageFiles} files Files of the package
     * @param {string} version What identifies the state of the package
     */
    update(id, files, version) {
        const { source } = this.get(id);
        const content = getFilesOf(files, source.root);
        if (!content.has(SKILL_FILE)) {
            throw new SkillError('The skill no longer exists at its source.');
        }
        parseSkillFile(content.get(SKILL_FILE).toString('utf8'), id);
        this.#write(id, content, { ...source, version, installedAt: Date.now() });
    }

    /**
     * Saves a skill that the user wrote in SillyTavern. Its other files stay as they are.
     * @param {string} id Id of the skill, empty for a new one
     * @param {{name: string, description: string, instructions: string}} skill What the user wrote
     * @returns {string} Id of the skill
     */
    write(id, skill) {
        if (!id) {
            const { name, content } = createSkillFile(skill);
            const folder = path.join(this.#folder, name);
            if (fs.existsSync(folder)) {
                throw new SkillError(`A skill named "${name}" already exists.`);
            }
            fs.mkdirSync(folder, { recursive: true });
            writeFileAtomicSync(path.join(folder, SKILL_FILE), content);
            return name;
        }
        const { kind, source, folder } = this.get(id);
        if (kind !== 'own' || source?.url) {
            throw new SkillError('Only skills created in SillyTavern can be edited.');
        }
        const file = resolveInside(folder, SKILL_FILE);
        writeFileAtomicSync(file, createSkillFile(skill, fs.readFileSync(file, 'utf8')).content);
        return id;
    }

    /**
     * Goes back to the state before the last update, and keeps the current one to go forward again.
     * @param {string} id Id of the skill
     */
    restore(id) {
        const { folder, canRestore } = this.get(id);
        if (!canRestore) {
            throw new SkillError('No previous version available.');
        }
        const previous = path.join(this.#folder, PREVIOUS_FOLDER, id);
        const swap = path.join(this.#folder, PREVIOUS_FOLDER, `.${randomUUID()}`);
        fs.renameSync(folder, swap);
        fs.renameSync(previous, folder);
        fs.renameSync(swap, previous);
        // The old state is not what the version says. Without it, the next update always installs.
        this.#changeIndex(index => index.sources[id].version = '');
    }

    /**
     * Removes a skill. The files of a linked folder stay.
     * @param {string} id Id of the skill
     */
    remove(id) {
        const { kind, folder } = this.get(id);
        if (kind === 'extension') {
            throw new SkillError('This skill belongs to an extension. Turn it off instead.');
        }
        if (kind === 'own') {
            fs.rmSync(folder, { recursive: true, force: true });
            fs.rmSync(path.join(this.#folder, PREVIOUS_FOLDER, id), { recursive: true, force: true });
        }
        this.#changeIndex(index => {
            delete index.sources[id];
            index.linked = index.linked.filter(x => x.id !== id);
        });
    }

    /**
     * Links folders that stay where they are.
     * @param {string} parent Absolute path the user entered
     * @param {string[]} roots Folders of the skills, relative to it
     * @returns {string[]} Ids of the skills
     */
    link(parent, roots) {
        const folders = roots.map(root => path.dirname(resolveInside(parent, path.join(root, SKILL_FILE))));
        const ids = [];
        this.#changeIndex(index => folders.forEach(folder => {
            const known = index.linked.find(x => x.folder === folder);
            const id = known?.id ?? `linked-${randomUUID()}`;
            known || index.linked.push({ id, folder });
            ids.push(id);
        }));
        return ids;
    }
}

/**
 * @param {PackageFiles} files Files of a package
 * @param {string} root Folder in it
 * @returns {PackageFiles} Files of this folder, with paths relative to it
 */
function getFilesOf(files, root) {
    const prefix = root ? `${root}/` : '';
    return new Map([...files].filter(([name]) => name.startsWith(prefix)).map(([name, data]) => [name.slice(prefix.length), data]));
}
