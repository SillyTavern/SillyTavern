import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import sanitize from 'sanitize-filename';
import { PUBLIC_DIRECTORIES } from '../constants.js';
import { clientRelativePath, isPathUnderParent } from '../util.js';
import { checkPath } from './archives.js';
import { SkillError } from './skill-file.js';
import { getRevision, listFiles, resolveInside } from './store.js';

/**
 * @typedef {object} ScriptRun What to run.
 * @property {string} folder Folder of the skill
 * @property {string} revision State of the skill that the user allowed, see getRevision()
 * @property {string} script Path of the script, in the skill or in the work folder
 * @property {boolean} isOwnCode Whether the script is in the work folder, because the model wrote it
 * @property {string[]} args Arguments
 * @property {Record<string, string>} files Text files to write into the work folder first
 * @property {{name: string, url: string}[]} attachments Files of the user in the chat
 * @property {string} workspace Id of the work folder
 */

/**
 * @typedef {object} ScriptResult
 * @property {number|null} exitCode Exit code, null if the script was stopped
 * @property {string} output What it wrote
 * @property {string} errors What it wrote as errors
 * @property {boolean} isTimeout Whether it took too long
 * @property {{name: string, url: string, size: number, isImage: boolean}[]} created New and changed files, saved with the files of the user
 * @property {string[]} skipped New files that were not saved
 */

const TIMEOUT = 5 * 60 * 1000;
const OUTPUT_LIMIT = 30 * 1000;
const MAX_CREATED_FILES = 20;
const MAX_CREATED_SIZE = 100 * 1024 * 1024;
const WORKSPACE_LIFETIME = 7 * 24 * 60 * 60 * 1000;
/** Folder in the work folder with the files of the chat. */
const INPUT_FOLDER = 'input';
const WORKSPACE_ID = /^[0-9a-f-]{36}$/;
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const IS_WINDOWS = process.platform === 'win32';

/** Placeholder for the folder of the skill in the arguments. */
const SKILL_PLACEHOLDER = '{skill}';

// On Windows, "bash" on its own would be the one of WSL, which has other paths
const getBash = () => IS_WINDOWS
    ? [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean).map(folder => [path.join(folder, 'Git', 'bin', 'bash.exe')])
    : [['bash'], ['sh']];
const POWERSHELL_OPTIONS = ['-NoProfile', '-NonInteractive', ...(IS_WINDOWS ? ['-ExecutionPolicy', 'Bypass'] : []), '-File'];

/**
 * Programs that run a kind of script, best first.
 * @type {Record<string, {name: string, commands: () => string[][]}>}
 */
const INTERPRETERS = {
    '.py': { name: 'Python', commands: () => IS_WINDOWS ? [['py', '-3'], ['python']] : [['python3'], ['python']] },
    '.js': { name: 'Node.js', commands: () => [[process.execPath]] },
    '.mjs': { name: 'Node.js', commands: () => [[process.execPath]] },
    '.cjs': { name: 'Node.js', commands: () => [[process.execPath]] },
    '.sh': { name: 'Bash', commands: getBash },
    '.bash': { name: 'Bash', commands: getBash },
    '.ps1': { name: 'PowerShell', commands: () => [['pwsh', ...POWERSHELL_OPTIONS], ...(IS_WINDOWS ? [['powershell', ...POWERSHELL_OPTIONS]] : [])] },
    '.rb': { name: 'Ruby', commands: () => [['ruby']] },
};

/**
 * Ends of the runs by work folder. Scripts in one work folder run one after the other.
 * @type {Map<string, Promise<any>>}
 */
const queues = new Map();

/**
 * Gets the work folder of a chat, and removes those that were not used for a long time.
 * @param {string} handle Handle of the user
 * @param {string} id Id of the work folder
 * @returns {string} Absolute path
 */
function openWorkspace(handle, id) {
    if (!WORKSPACE_ID.test(id)) {
        throw new SkillError('The chat has no valid work folder.');
    }
    const parent = path.resolve(globalThis.DATA_ROOT, '_cache', 'skills', handle);
    const folder = path.join(parent, id);
    fs.mkdirSync(folder, { recursive: true });
    const now = new Date();
    fs.utimesSync(folder, now, now);
    for (const name of fs.readdirSync(parent)) {
        const other = path.join(parent, name);
        if (WORKSPACE_ID.test(name) && now.getTime() - fs.statSync(other).mtimeMs > WORKSPACE_LIFETIME) {
            fs.rmSync(other, { recursive: true, force: true });
        }
    }
    return folder;
}

/**
 * Writes a file into the work folder.
 * @param {string} folder The work folder
 * @param {string} name Path in it
 * @param {(file: string) => void} write Writes the file
 */
function addToWorkspace(folder, name, write) {
    const file = path.join(folder, checkPath(name));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // A script could have left a link there
    if (!isPathUnderParent(fs.realpathSync(folder), path.join(fs.realpathSync(path.dirname(file)), path.basename(file))) || fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new SkillError(`The file "${name}" cannot be written.`);
    }
    write(file);
}

/**
 * Makes Node.js treat a script like one in a folder of its own. The data folder is usually in the folder of SillyTavern,
 * whose package.json would turn every .js file into an ES module, so that require() fails.
 * @param {string} script Absolute path of the script
 */
function separateFromServer(script) {
    const folder = [globalThis.DATA_ROOT, PUBLIC_DIRECTORIES.globalExtensions].map(x => path.resolve(x)).find(x => isPathUnderParent(x, script));
    const file = folder && path.join(folder, 'package.json');
    if (file && !fs.existsSync(file)) {
        fs.writeFileSync(file, '{}\n');
    }
}

/**
 * Stops a program and everything it started.
 * @param {import('node:child_process').ChildProcess} child The program
 */
function stop(child) {
    if (IS_WINDOWS) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
        return;
    }
    try {
        process.kill(-child.pid, 'SIGKILL');
    } catch {
        child.kill('SIGKILL');
    }
}

/** Collects text, but not more than a model can use. */
class Output {
    #text = '';
    #isCut = false;
    #decoder = new TextDecoder();

    /** @param {Buffer} data More output */
    add(data) {
        this.#text += this.#decoder.decode(data, { stream: true });
        this.#isCut ||= this.#text.length > OUTPUT_LIMIT;
        this.#text = this.#text.slice(0, OUTPUT_LIMIT);
    }

    toString() {
        return this.#text + (this.#isCut ? '\n[There was more output. Write long results to a file.]' : '');
    }
}

/**
 * Starts a program and waits until it ends.
 * @param {string[]} command Program and its arguments
 * @param {{cwd: string, env: Record<string, string>, signal: AbortSignal}} options Options
 * @returns {Promise<{exitCode: number|null, output: string, errors: string, isTimeout: boolean}|null>} Result, or null if there is no such program
 */
function runProgram([program, ...args], { cwd, env, signal }) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const child = spawn(program, args, { cwd, env, windowsHide: true, detached: !IS_WINDOWS, stdio: ['ignore', 'pipe', 'pipe'] });
        const output = new Output();
        const errors = new Output();
        let isTimeout = false;
        const onAbort = () => stop(child);
        const timer = setTimeout(() => {
            isTimeout = true;
            stop(child);
        }, TIMEOUT);
        const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
        };
        signal.addEventListener('abort', onAbort);
        child.stdout.on('data', data => output.add(data));
        child.stderr.on('data', data => errors.add(data));
        child.on('error', error => {
            finish();
            /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? resolve(null) : reject(new SkillError(`The script cannot be started: ${error.message}`));
        });
        child.on('close', exitCode => {
            finish();
            resolve({ exitCode, output: output.toString(), errors: errors.toString(), isTimeout });
        });
    });
}

/**
 * Saves the files that a script created, so that they stay when the work folder is gone.
 * @param {string} folder The work folder
 * @param {string[]} names Paths in it
 * @param {import('../users.js').UserDirectoryList} directories Directories of the user
 * @returns {Pick<ScriptResult, 'created'|'skipped'>} Saved files
 */
function saveCreatedFiles(folder, names, directories) {
    const created = [];
    const skipped = [];
    for (const name of names) {
        const file = resolveInside(folder, name);
        const { size } = fs.statSync(file);
        if (created.length >= MAX_CREATED_FILES || size > MAX_CREATED_SIZE) {
            skipped.push(name);
            continue;
        }
        const isImage = IMAGE.test(name);
        const target = path.join(isImage ? path.join(directories.userImages, 'skills') : directories.files, `${Date.now()}_${randomUUID().slice(0, 8)}_${sanitize(path.basename(name)).replace(/[#?%]/g, '_')}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(file, target);
        created.push({ name, url: clientRelativePath(directories.root, target), size, isImage });
    }
    return { created, skipped };
}

/**
 * @param {ScriptRun} run What to run
 * @param {{folder: string, directories: import('../users.js').UserDirectoryList, signal: AbortSignal}} context The work folder and the user
 * @returns {Promise<ScriptResult>} Result
 */
async function runInWorkspace(run, { folder, directories, signal }) {
    // The user allowed the files that the chat has now, so none of an earlier run may stay
    fs.rmSync(path.join(folder, INPUT_FOLDER), { recursive: true, force: true });
    for (const { name, url } of run.attachments) {
        const source = path.join(directories.root, decodeURIComponent(url));
        const isFromUser = [directories.files, directories.userImages].some(parent => isPathUnderParent(parent, source));
        if (isFromUser && fs.existsSync(source)) {
            addToWorkspace(folder, `${INPUT_FOLDER}/${sanitize(name) || path.basename(source)}`, file => {
                if (fs.existsSync(file)) {
                    throw new SkillError(`Two files of the chat have the name "${name}", so nothing was run.`);
                }
                fs.copyFileSync(source, file);
            });
        }
    }
    Object.entries(run.files).forEach(([name, text]) => addToWorkspace(folder, name, file => fs.writeFileSync(file, String(text))));

    const script = resolveInside(run.isOwnCode ? folder : run.folder, run.script);
    const interpreter = INTERPRETERS[path.extname(script).toLowerCase()];
    if (!interpreter) {
        throw new SkillError(`SillyTavern cannot run "${run.script}". It can run ${Object.keys(INTERPRETERS).join(', ')} files.`);
    }

    if (interpreter === INTERPRETERS['.js']) {
        separateFromServer(script);
    }

    const getState = () => new Map(listFiles(folder).map(({ path, size, time }) => [path, `${size} ${time}`]));
    const before = getState();
    // Scripts get nothing of what SillyTavern knows. This is no sandbox, they run with its rights.
    const env = { ...getDefaultEnvironment(), SKILL_DIR: run.folder, PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' };
    const args = run.args.map(arg => String(arg).replaceAll(SKILL_PLACEHOLDER, run.folder));
    if (getRevision(run.folder) !== run.revision) {
        throw new SkillError('The files of this skill changed in the meantime, so nothing was run. It can be tried again.');
    }
    for (const command of interpreter.commands()) {
        const result = await runProgram([...command, script, ...args], { cwd: folder, env, signal });
        if (result) {
            signal.throwIfAborted();
            const changed = [...getState()].filter(([name, state]) => before.get(name) !== state).map(([name]) => name);
            return { ...result, ...saveCreatedFiles(folder, changed, directories) };
        }
    }
    throw new SkillError(`"${run.script}" requires ${interpreter.name}, which is not installed on the SillyTavern server.`);
}

/**
 * Reads a script that the model wrote earlier, so that the user can see what would run.
 * @param {string} handle Handle of the user
 * @param {string} workspace Id of the work folder
 * @param {string} script Path of the script in the work folder
 * @returns {string} Its text
 */
export function readOwnScript(handle, workspace, script) {
    const file = resolveInside(openWorkspace(handle, workspace), script);
    if (fs.statSync(file).size > OUTPUT_LIMIT) {
        throw new SkillError(`"${script}" is too long to be shown to the user.`);
    }
    return fs.readFileSync(file, 'utf8');
}

/**
 * Runs a script of a skill, or one that the model wrote for it.
 * @param {ScriptRun} run What to run
 * @param {{handle: string, directories: import('../users.js').UserDirectoryList, signal: AbortSignal}} context The user, and what cancels the run
 * @returns {Promise<ScriptResult>} Result
 */
export async function runScript(run, { handle, directories, signal }) {
    const folder = openWorkspace(handle, run.workspace);
    const previous = queues.get(folder) ?? Promise.resolve();
    const current = previous.then(() => runInWorkspace(run, { folder, directories, signal }));
    const end = current.catch(() => { }).finally(() => queues.get(folder) === end && queues.delete(folder));
    queues.set(folder, end);
    return current;
}
