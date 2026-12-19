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

/** @returns {string} Why the downloads would not use the proxy of SillyTavern (`requestProxy`), empty if they do */
function getProxyProblem() {
    const proxy = process.env.all_proxy;
    if (proxy && !/^https?:/i.test(proxy)) {
        return 'Hindsight can only be downloaded through an HTTP proxy.';
    }
    if (proxy && !process.allowedNodeEnvironmentFlags.has('--use-env-proxy')) {
        return 'Hindsight can\'t be downloaded through your proxy with this version of Node.js. Please update Node.js.';
    }
    return '';
}

/** @returns {NodeJS.ProcessEnv} What the program gets to know */
function getEnvironment() {
    const proxy = process.env.all_proxy;
    return {
        // Settings of another Hindsight on this computer could make all users share one database.
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^HINDSIGHT_/i.test(name))),
        ...(proxy ? { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, HTTPS_PROXY: proxy } : {}),
        // In the Electron app, this makes the program behave like Node.js.
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    };
}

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
        env: { ...getEnvironment(), ...env },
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
    /** @type {Promise<boolean>|null} While something is under way */
    #work = null;
    #isCancelled = false;
    /** @type {HelperMessage|null} Last message while something is under way */
    #progress = null;
    /** Why it did not work the last time */
    #problem = '';

    /** Whether the administrators may install it from the settings */
    get isAllowed() {
        return !!getConfigValue('memory.allowInstall', true, 'boolean');
    }

    /**
     * @returns {Promise<{ state: 'unavailable'|'missing'|'outdated'|'busy'|'installed', problem: string, progress?: HelperMessage|null, canRemove?: boolean }>}
     * What is there. `problem` says why it is unavailable, or what went wrong the last time
     */
    async getState() {
        const module = findInPackage(PACKAGE);
        if (!module) {
            return { state: 'unavailable', problem: 'This version of SillyTavern can\'t install Hindsight.' };
        }
        if (this.#work) {
            return { state: 'busy', problem: '', progress: this.#progress };
        }
        const { getInstallation, getSystemProblem, isInstalled, isRemovable } = await import(pathToFileURL(module).href);
        const directory = getDirectory();
        const systemProblem = getSystemProblem(directory);
        if (systemProblem) {
            return { state: 'unavailable', problem: systemProblem };
        }
        const state = isInstalled(directory) ? 'installed' : getInstallation(directory) ? 'outdated' : 'missing';
        return { state, problem: this.#problem, canRemove: isRemovable(directory) };
    }

    /**
     * Installs or updates it. Does not wait for it, because that takes minutes.
     * @param {() => Promise<any>} stopAll Ends every Hindsight that runs. None can start again until this is done
     * @param {() => void} onInstalled Called if it worked
     */
    install(stopAll, onInstalled) {
        this.#start('install', stopAll).then(isDone => isDone && onInstalled());
    }

    /**
     * Deletes it. The memories stay.
     * @param {() => Promise<any>} stopAll Ends every Hindsight that runs. None can start again
     */
    async remove(stopAll) {
        await this.#start('remove', stopAll);
    }

    /** Ends what is under way. */
    async cancel() {
        this.#isCancelled = true;
        this.#helper?.stop();
        await this.#work;
    }

    /**
     * @param {string} command Command of the program
     * @param {() => Promise<any>} stopAll Happens before it
     * @returns {Promise<boolean>} Whether it worked
     */
    async #start(command, stopAll) {
        if (this.#work) {
            return false;
        }
        this.#isCancelled = false;
        this.#progress = null;
        this.#work = this.#run(command, stopAll).catch(error => error.message).then(problem => {
            this.#helper = null;
            this.#work = null;
            this.#problem = problem;
            problem && console.warn('Memory:', problem);
            return !problem;
        });
        return this.#work;
    }

    /** @returns {Promise<string>} Why it did not work, empty if it did */
    async #run(command, stopAll) {
        const problem = command === 'install' ? getProxyProblem() : '';
        if (problem) {
            return problem;
        }
        await stopAll();
        if (this.#isCancelled) {
            return 'Cancelled';
        }
        console.info('Memory: Hindsight,', command);
        this.#helper = startHelper([command], message => { this.#progress = message; });
        return this.#helper.ended;
    }
}

export const installation = new HindsightInstallation();
