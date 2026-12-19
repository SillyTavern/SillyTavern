import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

import { getConfigValue, tryParse } from '../util.js';

/**
 * Hindsight is installed and run by a program of its own, the package "sillytavern-hindsight". SillyTavern only starts that
 * program and listens to it. The program ends when SillyTavern does, because then its input is closed.
 */
const PACKAGE = 'sillytavern-hindsight';

/** @typedef {{ type: string, [key: string]: any }} HelperMessage */

/** @returns {string} Folder of the installation, for all users */
const getDirectory = () => path.resolve(globalThis.DATA_ROOT, '_hindsight');

/** @returns {string} Path of a file of the package, empty if the package is not there */
function findInPackage(name) {
    try {
        return createRequire(import.meta.url).resolve(name);
    } catch {
        return '';
    }
}

/**
 * Starts the program.
 * @param {string[]} args Command and options
 * @param {(message: HelperMessage) => void} onMessage Gets everything that the program tells
 * @param {NodeJS.ProcessEnv} [env] Variables to add
 * @returns {{ stop: () => void, ended: Promise<string> }} `stop` asks it to end. `ended` gets the last error, empty if there was none
 */
export function startHelper(args, onMessage, env = {}) {
    const child = spawn(process.execPath, [findInPackage(`${PACKAGE}/cli`), ...args, '--json', '--directory', getDirectory()], {
        stdio: ['pipe', 'pipe', 'inherit'],
        windowsHide: true,
        // Otherwise a terminal that is closed ends it at once
        detached: process.platform !== 'win32',
        // In the Electron app, this makes the program behave like Node.js.
        env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), ...env },
    });
    let problem = '';
    child.stdin.on('error', () => { /* It has ended already */ });
    createInterface(child.stdout).on('line', line => {
        const message = tryParse(line);
        if (!message) {
            return;
        }
        problem = message.type === 'error' ? String(message.message) : problem;
        onMessage(message);
    });
    return {
        stop: () => { child.stdin.end(); },
        ended: new Promise(resolve => {
            child.on('error', error => resolve(error.message));
            child.on('close', code => resolve(problem || (code ? `It has ended (${code})` : '')));
        }),
    };
}

/** The installation of Hindsight on this computer. All users share it, but each one has an own database. */
class HindsightInstallation {
    /** @type {{ stop: () => void, ended: Promise<string> }|null} */
    #helper = null;
    /** @type {HelperMessage|null} Last message while something is under way */
    #progress = null;
    /** Why it did not work the last time */
    #problem = '';

    /** Whether the administrators may install it from the settings */
    get isAllowed() {
        return !!getConfigValue('memory.allowInstall', true, 'boolean');
    }

    /**
     * @returns {Promise<{ state: 'unavailable'|'missing'|'outdated'|'busy'|'installed', problem: string, progress: HelperMessage|null }>}
     * What is there. `problem` says why it is unavailable, or what went wrong the last time
     */
    async getState() {
        const module = findInPackage(PACKAGE);
        if (!module) {
            return { state: 'unavailable', problem: 'This version of SillyTavern can\'t install Hindsight.', progress: null };
        }
        if (this.#helper) {
            return { state: 'busy', problem: '', progress: this.#progress };
        }
        const { getInstallation, getSystemProblem, isInstalled } = await import(pathToFileURL(module).href);
        const directory = getDirectory();
        const systemProblem = getSystemProblem(directory);
        if (systemProblem) {
            return { state: 'unavailable', problem: systemProblem, progress: null };
        }
        const state = isInstalled(directory) ? 'installed' : getInstallation(directory) ? 'outdated' : 'missing';
        return { state, problem: this.#problem, progress: null };
    }

    /**
     * Installs or updates it. Does not wait for it, because that takes minutes.
     * @param {() => void} onInstalled Called if it worked
     */
    install(onInstalled) {
        this.#start('install').then(isDone => isDone && onInstalled());
    }

    /** Deletes it. Nobody may use it any more. The memories stay. */
    async remove() {
        await this.#start('remove');
    }

    /** Ends what is under way. */
    async cancel() {
        this.#helper?.stop();
        await this.#helper?.ended;
    }

    /**
     * @param {string} command Command of the program
     * @returns {Promise<boolean>} Whether it worked
     */
    async #start(command) {
        if (this.#helper) {
            return false;
        }
        console.info('Memory: Hindsight,', command);
        this.#problem = '';
        this.#progress = null;
        this.#helper = startHelper([command], message => { this.#progress = message; });
        this.#problem = await this.#helper.ended;
        this.#helper = null;
        this.#problem && console.warn('Memory:', this.#problem);
        return !this.#problem;
    }
}

export const installation = new HindsightInstallation();
