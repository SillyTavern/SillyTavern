import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import fetch from 'node-fetch';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

/**
 * A decision model that runs on the computer of the server: llama.cpp with one small model.
 * Both are pinned to a version and checked before they are used. Change them together, and test the result.
 *
 * @typedef {object} LocalFile
 * @property {string} url Where to get it
 * @property {number} size Size in bytes
 * @property {string} sha256 Checksum
 * @property {boolean} [hasGpu] Whether the program can use a GPU, and can be told not to
 */

const LLAMA_CPP_VERSION = 'b13523';

/** Builds of llama.cpp by platform and architecture. The one for Windows on x64 has Vulkan, and also runs without a GPU. On macOS it always uses the GPU. */
const LLAMA_CPP_BUILDS = Object.freeze({
    'win32-x64': { file: 'bin-win-vulkan-x64.zip', size: 31100698, sha256: '6f2583e64c182300175528b444c16830eb3badf535404263049080f6cf25440a', hasGpu: true },
    'win32-arm64': { file: 'bin-win-cpu-arm64.zip', size: 15551187, sha256: '4c33eb266c7714e06f956c74ceca5f5697fea3b7c141b64072db2e2dfe30c3e4' },
    'darwin-arm64': { file: 'bin-macos-arm64.tar.gz', size: 17858865, sha256: '66414682d9c2cc6815ece5b824d95eb7733ba0ef131e06caa1e7be7fa318efcb' },
    'linux-x64': { file: 'bin-ubuntu-x64.tar.gz', size: 24790571, sha256: '5f9addb8b9a310cffb33c0f6037d88a04e8be1cb11a530728758de58128c161c' },
    'linux-arm64': { file: 'bin-ubuntu-arm64.tar.gz', size: 20194132, sha256: '79fca63369bfaec55db4f002fc07b811032d579730fb1b305d4037a9eee8c04e' },
});

/** Apache-2.0, https://huggingface.co/ggml-org/Kev-0.8B-GGUF */
const MODEL = Object.freeze({
    id: 'kev-0.8b',
    url: 'https://huggingface.co/ggml-org/Kev-0.8B-GGUF/resolve/9231cb757e3320120077e42e52371971968f008d/Kev-0.8B-Q8_0.gguf',
    size: 812406304,
    sha256: '27278f34eb3273bceea4c053dc50dd61a5161da21a718c4aacdf8fd5830771d0',
});

/** Tokens for the state and one question. The interface keeps below this, see `LOCAL_LIMITS` in protocols.js. */
const CONTEXT_SIZE = 8192;
/** Memory grows with this, up to several GB for a batch as large as the context */
const BATCH_SIZE = 512;
const START_TIMEOUT = 2 * 60 * 1000;
/** The model is unloaded when it was not asked anything for this time */
const IDLE_TIMEOUT = 10 * 60 * 1000;
/** With less, the model, the browser and the system hardly fit next to each other. Devices sold with 8 GB report a bit less than that. */
const LOW_MEMORY = 6e9;
const LOG_LENGTH = 4000;
const MARKER_FILE = 'installed.json';

/** A problem that can be shown to the user */
export class LocalModelError extends Error {
    /**
     * @param {string} message Error message
     * @param {number} [status] HTTP status to answer with
     */
    constructor(message, status = 500) {
        super(message);
        this.status = status;
    }
}

/**
 * @returns {LocalFile|null} Build of llama.cpp for this computer, or null if there is none
 */
function getBuild() {
    const build = LLAMA_CPP_BUILDS[`${process.platform}-${process.arch}`];
    // The Linux builds need glibc. Alpine, which the Docker image uses, does not have it.
    if (!build || fs.existsSync('/etc/alpine-release')) return null;
    const { file, ...rest } = build;
    return { ...rest, url: `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_VERSION}/llama-${LLAMA_CPP_VERSION}-${file}` };
}

/**
 * Downloads a file and checks that it is the expected one.
 * @param {LocalFile} file File
 * @param {string} target Path to write to
 * @param {AbortSignal} signal Signal to cancel
 * @param {(bytes: number) => void} onProgress Gets the size of each part
 */
async function download(file, target, signal, onProgress) {
    const response = await fetch(file.url, { signal });
    if (!response.ok) throw new LocalModelError(`Download failed: ${new URL(file.url).hostname} answered with ${response.status}.`);
    const hash = createHash('sha256');
    const check = new Transform({
        transform(chunk, _encoding, callback) {
            hash.update(chunk);
            onProgress(chunk.length);
            callback(null, chunk);
        },
    });
    await pipeline(response.body, check, fs.createWriteStream(target), { signal });
    if (hash.digest('hex') !== file.sha256) throw new LocalModelError('Download failed: wrong checksum.');
}

/**
 * Unpacks an archive with the tar program, which Windows, macOS and Linux have. The one of Windows reads zip files too.
 * @param {string} archive Archive file
 * @param {string} directory Existing folder to unpack to
 * @param {AbortSignal} signal Signal to cancel
 */
async function unpack(archive, directory, signal) {
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    await new Promise((resolve, reject) => {
        const child = spawn(tar, ['-xf', archive, '-C', directory], { windowsHide: true, stdio: 'ignore', signal });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new LocalModelError('Could not unpack llama.cpp.')));
    });
}

/**
 * @param {string} directory Folder
 * @returns {Promise<string[]>} Paths of all files in it. None if it does not exist.
 */
async function listFiles(directory) {
    const entries = await fs.promises.readdir(directory, { recursive: true, withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    return entries.filter(x => x.isFile()).map(x => path.join(x.parentPath ?? x.path, x.name));
}

/** @returns {number} Memory of this computer in bytes. In a container, its limit. */
function getMemory() {
    // Without a limit, this is 0, missing, or larger than the memory there is
    const limit = process.constrainedMemory?.() || Infinity;
    return Math.min(os.totalmem(), limit);
}

/**
 * @param {string} url Address of the server
 * @param {string} key Key for its requests
 * @param {object} body Request in the System One format
 * @param {AbortSignal} signal Signal to cancel
 * @returns {Promise<import('node-fetch').Response>} Answer
 */
const postQuestions = async (url, key, body, signal) => await fetch(`${url}/v1/systemone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
    body: JSON.stringify(body),
    signal,
});

/** @returns {Promise<number>} A port that is free right now */
async function getFreePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', () => resolve()));
    const { port } = /** @type {net.AddressInfo} */ (server.address());
    await new Promise(resolve => server.close(resolve));
    return port;
}

/**
 * @typedef {object} LocalModelStatus
 * @property {string} model Name of the model
 * @property {boolean} supported Whether there is a build for this computer
 * @property {boolean} installed Whether it can be used
 * @property {boolean} running Whether it is loaded, or about to be
 * @property {boolean} loading Whether it is being loaded into memory
 * @property {boolean} hasGpu Whether it can be chosen if it uses the GPU
 * @property {boolean} gpuFailed Whether the GPU was tried, and did not work
 * @property {number} downloadSize Bytes to download
 * @property {number} diskSize Bytes on the disk
 * @property {number} memory Memory of this computer in bytes, or what a container may use of it
 * @property {boolean} lowMemory Whether that is little for the model
 * @property {{done: number, total: number}|null} progress Running download
 * @property {string|null} error Why the last download failed
 */

/**
 * @typedef {object} LocalServer
 * @property {import('node:child_process').ChildProcess|null} child Process, as soon as it is started
 * @property {Promise<string>} ready Gives the address when the model is loaded
 * @property {string} key Key for its requests
 * @property {boolean} useGpu Whether it may use the GPU
 * @property {boolean} isLoaded Whether the model is loaded
 * @property {AbortController} controller Ends the start
 */

export class LocalDecisionModel {
    #directory;
    #build;
    #model;
    #getCommand;
    #idleTimeout;
    #memory;
    /** @type {{controller: AbortController, promise: Promise<void>, done: number}|null} */
    #installation = null;
    /** @type {string|null} */
    #installError = null;
    /** @type {LocalServer|null} */
    #server = null;
    #active = 0;
    /** @type {NodeJS.Timeout|undefined} */
    #idleTimer;
    #removing = false;
    #gpuFailed = false;

    /**
     * @param {string} directory Folder for the files. It is deleted as a whole.
     * @param {object} [options] For tests
     * @param {LocalFile|null} [options.build] Archive with the program
     * @param {LocalFile & {id: string}} [options.model] Model file
     * @param {(program: string) => string[]} [options.getCommand] Gets how to start the program
     * @param {number} [options.idleTimeout] Time until the model is unloaded
     * @param {number} [options.memory] Memory of this computer in bytes
     */
    constructor(directory, { build = getBuild(), model = MODEL, getCommand = program => [program], idleTimeout = IDLE_TIMEOUT, memory = getMemory() } = {}) {
        this.#directory = directory;
        this.#build = build;
        this.#model = model;
        this.#getCommand = getCommand;
        this.#idleTimeout = idleTimeout;
        this.#memory = memory;
    }

    /** @returns {string|null} Path of the program, or null if this version is not installed */
    #getProgram() {
        try {
            const marker = JSON.parse(fs.readFileSync(path.join(this.#directory, MARKER_FILE), 'utf8'));
            if (marker.build !== this.#build?.sha256 || marker.model !== this.#model.sha256) return null;
            const program = path.join(this.#directory, marker.program);
            return fs.existsSync(program) && fs.existsSync(this.#modelPath) ? program : null;
        } catch {
            // Not installed, or not completely
            return null;
        }
    }

    get #modelPath() {
        return path.join(this.#directory, 'model.gguf');
    }

    get #downloadSize() {
        return (this.#build?.size ?? 0) + this.#model.size;
    }

    /** @returns {Promise<LocalModelStatus>} What is there */
    async getStatus() {
        const sizes = await Promise.all((await listFiles(this.#directory)).map(file => fs.promises.stat(file).then(x => x.size, () => 0)));
        return {
            model: this.#model.id,
            supported: !!this.#build,
            installed: !this.#installation && !!this.#getProgram(),
            running: !!this.#server,
            loading: !!this.#server && !this.#server.isLoaded,
            hasGpu: !!this.#build?.hasGpu,
            gpuFailed: this.#gpuFailed,
            downloadSize: this.#downloadSize,
            diskSize: sizes.reduce((sum, size) => sum + size, 0),
            memory: this.#memory,
            lowMemory: this.#memory < LOW_MEMORY,
            progress: this.#installation ? { done: this.#installation.done, total: this.#downloadSize } : null,
            error: this.#installError,
        };
    }

    /**
     * Downloads the program and the model. Does nothing if they are there, or if this is running already.
     * @returns {Promise<void>} Resolves when it has ended. A failure is in the status.
     */
    async install() {
        if (!this.#build) throw new LocalModelError('The local model is not supported on this system.', 400);
        if (this.#removing) throw new LocalModelError('The local model is being deleted.', 409);
        if (this.#installation) return await this.#installation.promise;
        if (this.#getProgram()) return;

        this.#installError = null;
        const installation = { controller: new AbortController(), promise: Promise.resolve(), done: 0 };
        this.#installation = installation;
        installation.promise = this.#downloadAll(installation).catch(async error => {
            if (!installation.controller.signal.aborted) {
                console.error('The local decision model could not be downloaded:', error);
                this.#installError = error instanceof LocalModelError ? error.message : error?.code === 'ENOSPC' ? 'Download failed: Not enough disk space.' : 'Download failed. Check the server console for details.';
            }
            await this.#deleteFiles();
        }).finally(() => { this.#installation = null; });
        await installation.promise;
    }

    /** @param {{controller: AbortController, done: number}} installation */
    async #downloadAll(installation) {
        const { signal } = installation.controller;
        const onProgress = bytes => { installation.done += bytes; };
        // Parts of an earlier version, or of a download that was cut off
        await this.#deleteFiles();
        const programs = path.join(this.#directory, 'llama.cpp');
        await fs.promises.mkdir(programs, { recursive: true });

        console.log('Downloading the local decision model...');
        const archive = path.join(this.#directory, 'archive');
        await download(this.#build, archive, signal, onProgress);
        await unpack(archive, programs, signal);
        await fs.promises.rm(archive);
        const program = (await listFiles(programs)).find(x => /^llama-server(\.exe)?$/.test(path.basename(x)));
        if (!program) throw new LocalModelError('The llama.cpp archive is incomplete.');
        await download(this.#model, this.#modelPath, signal, onProgress);

        signal.throwIfAborted();
        writeFileAtomicSync(path.join(this.#directory, MARKER_FILE), JSON.stringify({ build: this.#build.sha256, model: this.#model.sha256, program: path.relative(this.#directory, program) }));
        console.log('The local decision model is ready.');
    }

    async #deleteFiles() {
        // Windows frees the files of a program a moment after it has ended
        await fs.promises.rm(this.#directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }

    /** Stops everything and deletes all files. Also cancels a running download. */
    async remove() {
        if (this.#removing) return;
        this.#removing = true;
        try {
            this.#installation?.controller.abort();
            await this.#installation?.promise;
            await this.#stop();
            await this.#deleteFiles();
            this.#installError = null;
            this.#gpuFailed = false;
        } finally {
            this.#removing = false;
        }
    }

    async #stop() {
        clearTimeout(this.#idleTimer);
        const server = this.#server;
        if (!server) return;
        this.#server = null;
        server.controller.abort();
        await server.ready.catch(() => { });
        const { child } = server;
        if (!child || child.exitCode !== null || child.signalCode !== null) return;
        const ended = new Promise(resolve => child.once('exit', resolve));
        child.kill();
        await ended;
    }

    /**
     * @param {string} program Path of the program
     * @param {boolean} useGpu Whether it may use the GPU
     * @returns {LocalServer} Started server
     */
    #start(program, useGpu) {
        // Other programs, and pages in the browser, could reach the port as well
        const key = randomBytes(24).toString('hex');
        /** @type {LocalServer} */
        const server = { child: null, key, useGpu, controller: new AbortController(), ready: Promise.resolve(''), isLoaded: false };
        server.ready = this.#launch(server, program);
        return server;
    }

    /**
     * Loads the model. If that fails with the GPU, it is loaded without it.
     * @param {LocalServer} server Server to start
     * @param {string} program Path of the program
     * @returns {Promise<string>} Address, when the model is loaded
     */
    async #launch(server, program) {
        const { signal } = server.controller;
        if (server.useGpu) {
            try {
                if (!await this.#hasGpu(program)) throw new Error('No GPU found.');
                return await this.#run(server, program, true);
            } catch (error) {
                if (!signal.aborted) {
                    console.warn('The local decision model uses the processor:', error.message);
                    this.#gpuFailed = true;
                    server.useGpu = false;
                }
            }
        }
        try {
            signal.throwIfAborted();
            return await this.#run(server, program, false);
        } catch (error) {
            // Not if it was stopped meanwhile
            if (!signal.aborted) console.error('The local decision model could not be started:', error);
            if (this.#server === server) this.#server = null;
            throw new LocalModelError('Could not start the local model. Check the server console for details.');
        }
    }

    /**
     * @param {string} program Path of the program
     * @returns {Promise<boolean>} Whether it finds a GPU
     */
    async #hasGpu(program) {
        const [command, ...args] = this.#getCommand(program);
        const { stdout, stderr } = await promisify(execFile)(command, [...args, '--list-devices'], { windowsHide: true, timeout: START_TIMEOUT, env: process.env });
        return /^\s+\S+: .*MiB/m.test(stdout + stderr);
    }

    /**
     * @param {LocalServer} server Server to start
     * @param {string} program Path of the program
     * @param {boolean} useGpu Whether it uses the GPU
     * @returns {Promise<string>} Address, when it can answer
     */
    async #run(server, program, useGpu) {
        const controller = new AbortController();
        const signal = AbortSignal.any([server.controller.signal, controller.signal]);
        const timer = setTimeout(() => controller.abort(new Error('It took too long.')), START_TIMEOUT);
        let log = '';
        /** @type {import('node:child_process').ChildProcess|null} */
        let child = null;
        try {
            const port = await getFreePort();
            signal.throwIfAborted();
            const [command, ...args] = this.#getCommand(program);
            child = spawn(command, [
                ...args,
                '--model', this.#modelPath, '--alias', this.#model.id,
                '--host', '127.0.0.1', '--port', String(port),
                '--ctx-size', String(CONTEXT_SIZE), '--ubatch-size', String(BATCH_SIZE), '--parallel', '1', '--cache-ram', '0', '--offline',
                ...(this.#build?.hasGpu && !useGpu ? ['--device', 'none'] : []),
            ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LLAMA_API_KEY: server.key } });
            server.child = child;
            const onOutput = data => { log = (log + data).slice(-LOG_LENGTH); };
            child.stdout.on('data', onOutput);
            child.stderr.on('data', onOutput);
            child.once('error', error => controller.abort(error));
            const onExit = () => server.child?.kill();
            process.once('exit', onExit);
            child.once('exit', code => {
                process.off('exit', onExit);
                controller.abort(new Error(`It ended with the code ${code}.`));
                if (!server.isLoaded || this.#server !== server) return;
                // It crashed, or somebody ended it
                this.#server = null;
                if (useGpu) this.#gpuFailed = true;
            });

            const url = `http://127.0.0.1:${port}`;
            while (!await fetch(`${url}/health`, { signal }).then(x => x.ok, () => false)) {
                signal.throwIfAborted();
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            if (useGpu) await this.#warmUp(url, server.key, signal);
            server.isLoaded = true;
            return url;
        } catch (error) {
            child?.kill();
            const reason = signal.aborted ? signal.reason : error;
            throw new Error(`${reason?.message}\n${log}`, { cause: error });
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Asks something with a known answer. With a GPU, the first question compiles shaders, which can take longer than a question may.
     * A driver can also fail only now, or calculate wrong values.
     * @param {string} url Address of the server
     * @param {string} key Key for its requests
     * @param {AbortSignal} signal Signal to cancel
     */
    async #warmUp(url, key, signal) {
        const questions = {
            rain: { type: 'noul', instructions: 'Is it raining?' },
            place: { type: 'choice', instructions: 'Where does the rain fall?', criteria: { roof: null, desert: null } },
        };
        const response = await postQuestions(url, key, { model: this.#model.id, state: 'Rain is falling on the roof. '.repeat(100), questions }, signal);
        const answers = response.ok ? (await response.json()).answers : null;
        if (!(answers?.rain?.noul > 0.5) || answers.place?.choice !== 'roof') throw new Error('The GPU gives wrong answers.');
    }

    /**
     * Asks the model. Loads it first, if it is not loaded.
     * @param {object} body Request in the System One format
     * @param {AbortSignal} signal Signal to cancel
     * @param {object} [options] Options
     * @param {boolean} [options.useGpu] Whether it may use the GPU. A change unloads the model, as soon as it has no other question.
     * @returns {Promise<{status: number, text: string}>} Answer of the server
     */
    async ask(body, signal, { useGpu = true } = {}) {
        if (this.#removing) throw new LocalModelError('The local model is being deleted.', 409);
        // Switching it off and on again is another try
        if (!useGpu) this.#gpuFailed = false;
        const canUseGpu = useGpu && !!this.#build?.hasGpu && !this.#gpuFailed;
        if (this.#server && this.#server.useGpu !== canUseGpu && this.#active === 0) await this.#stop();
        if (!this.#server) {
            const program = this.#getProgram();
            if (!program || this.#installation) throw new LocalModelError('The local model is not downloaded.', 409);
            this.#server = this.#start(program, canUseGpu);
        }
        const { ready, key } = this.#server;
        clearTimeout(this.#idleTimer);
        this.#active++;
        try {
            const url = await ready;
            const response = await postQuestions(url, key, body, signal);
            return { status: response.status, text: await response.text() };
        } catch (error) {
            if (signal.aborted) throw error;
            if (this.#removing) throw new LocalModelError('The local model is being deleted.', 409);
            if (error instanceof LocalModelError) throw error;
            console.error('The local decision model did not answer:', error.message);
            throw new LocalModelError('The local model has stopped. Check the server console for details.');
        } finally {
            this.#active--;
            if (this.#active === 0 && this.#server) {
                clearTimeout(this.#idleTimer);
                this.#idleTimer = setTimeout(() => this.#stop(), this.#idleTimeout).unref();
            }
        }
    }
}
