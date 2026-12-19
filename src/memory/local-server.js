import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { HindsightClient, HindsightError } from './hindsight.js';

/** @typedef {{ url: string, key: string }} HindsightConnection */

/** The first start also creates the database and downloads a small search model. */
const START_TIMEOUT = 15 * 60 * 1000;
const CHECK_INTERVAL = 1000;
const STOP_TIMEOUT = 20 * 1000;
const LOG_END_LENGTH = 300;

/**
 * Ends Hindsight when its input is closed. That also happens when SillyTavern crashes, so it never stays behind. On Windows
 * it is the only way to end it properly. Otherwise its database would go on running. The input gets replaced first, because
 * while one thread reads from a pipe, Windows blocks every library that only looks at it.
 */
const LAUNCHER = `
import os, signal, sys, threading, time
pipe = os.dup(0)
os.dup2(os.open(os.devnull, os.O_RDONLY), 0)
def wait_for_end():
    os.read(pipe, 1)
    signal.raise_signal(signal.SIGINT)
    time.sleep(${STOP_TIMEOUT / 1000})
    os._exit(1)
threading.Thread(target=wait_for_end, daemon=True).start()
sys.argv = ['hindsight-api']
from hindsight_api.main import main
main()
`;

/** @returns {Promise<number>} A port on this computer that nobody uses */
function getFreePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
            const { port } = /** @type {net.AddressInfo} */ (server.address());
            server.close(() => resolve(port));
        });
    });
}

/** A Hindsight server that SillyTavern starts for one user, and that ends together with it. */
export class LocalHindsight {
    /** @type {import('node:child_process').ChildProcess|null} */
    #process = null;
    /** @type {HindsightConnection|null} */
    #connection = null;
    /** @type {Promise<void>|null} */
    #starting = null;
    /** Why it is not running, until someone was told */
    #failure = '';
    /** Changes when it is stopped, so that a start that is under way notices */
    #starts = 0;

    /**
     * @param {object} options
     * @param {string} options.python Python that Hindsight is installed in, empty if there is none
     * @param {string} options.directory Folder for the database and the log
     * @param {string} options.cacheDirectory Folder for the search model
     * @param {import('./model-relay.js').ModelRelay} options.relay Gives it a language model
     */
    constructor({ python, directory, cacheDirectory, relay }) {
        this.python = python;
        this.directory = directory;
        this.cacheDirectory = cacheDirectory;
        this.relay = relay;
    }

    get isInstalled() {
        return !!this.python;
    }

    get isStarting() {
        return !!this.#starting;
    }

    /** Why the language model did not answer, empty if it did */
    get modelProblem() {
        return this.relay.problem;
    }

    /**
     * Starts the server if it is not running. Does not wait for it, because that can take minutes.
     * @returns {HindsightConnection|null} How to reach it, null while it starts. Throws if it could not be started, and tries again the next time
     */
    getConnection() {
        if (this.#connection || this.#starting) {
            return this.#connection;
        }
        if (this.#failure) {
            const message = this.#failure;
            this.#failure = '';
            throw new HindsightError(message);
        }
        const start = ++this.#starts;
        this.#starting = this.#start(start)
            .catch(error => { this.#failure = start === this.#starts ? error.message : ''; })
            .finally(() => { this.#starting = null; });
        return null;
    }

    /** @param {number} start Number of this start */
    async #start(start) {
        if (!this.isInstalled) {
            throw new Error('Hindsight is not installed');
        }
        const logFile = path.join(this.directory, 'hindsight.log');
        fs.mkdirSync(this.directory, { recursive: true });
        fs.mkdirSync(this.cacheDirectory, { recursive: true });
        const { url: modelUrl, password } = await this.relay.start();
        const port = await getFreePort();
        if (start !== this.#starts) {
            return this.relay.stop();
        }
        const connection = { url: `http://127.0.0.1:${port}`, key: crypto.randomBytes(32).toString('hex') };
        const name = crypto.createHash('sha256').update(this.directory).digest('hex').slice(0, 12);

        const log = fs.openSync(logFile, 'w');
        const child = spawn(this.python, ['-P', '-c', LAUNCHER], {
            stdio: ['pipe', log, log],
            windowsHide: true,
            // Otherwise a terminal that is closed ends it at once, and its database goes on running
            detached: process.platform !== 'win32',
            cwd: this.directory,
            env: {
                HINDSIGHT_API_DATABASE_URL: `pg0://sillytavern-${name}?data_dir=${encodeURIComponent(path.join(this.directory, 'database'))}`,
                HINDSIGHT_API_EMBEDDINGS_PROVIDER: 'onnx',
                HINDSIGHT_API_RERANKER_PROVIDER: 'rrf',
                HINDSIGHT_API_LLM_MAX_CONCURRENT: '4',
                HF_HOME: this.cacheDirectory,
                HF_HUB_DISABLE_TELEMETRY: '1',
                DO_NOT_TRACK: '1',
                // Someone who knows Hindsight can change what is above, for example to use another database.
                ...process.env,
                PYTHONUTF8: '1',
                HINDSIGHT_API_HOST: '127.0.0.1',
                HINDSIGHT_API_PORT: String(port),
                HINDSIGHT_API_MCP_ENABLED: 'false',
                HINDSIGHT_API_TENANT_EXTENSION: 'hindsight_api.extensions.builtin.tenant:ApiKeyTenantExtension',
                HINDSIGHT_API_TENANT_API_KEY: connection.key,
                HINDSIGHT_API_LLM_PROVIDER: 'openai',
                HINDSIGHT_API_LLM_BASE_URL: modelUrl,
                HINDSIGHT_API_LLM_API_KEY: password,
                HINDSIGHT_API_LLM_MODEL: 'sillytavern',
                HINDSIGHT_API_SKIP_LLM_VERIFICATION: 'true',
            },
        });
        fs.closeSync(log);
        this.#process = child;
        let problem = '';
        const onEnd = reason => {
            if (this.#process === child) {
                problem = reason;
                this.#process = null;
                this.#connection = null;
                this.relay.stop();
                start === this.#starts && console.warn('Memory:', reason);
            }
        };
        child.stdin.on('error', () => { /* It has ended already */ });
        child.on('error', error => onEnd(`Hindsight can't be started: ${error.message}`));
        child.on('exit', code => onEnd(`Hindsight has ended (${code}). ${fs.readFileSync(logFile, 'utf8').trim().slice(-LOG_END_LENGTH)}`));

        console.info('Memory: Hindsight is starting. Its log is', logFile);
        const client = new HindsightClient(connection.url, '', connection.key);
        const end = Date.now() + START_TIMEOUT;
        while (!await client.check().catch(() => '')) {
            if (this.#process !== child) {
                throw new Error(problem);
            }
            if (Date.now() > end) {
                await this.#end(child);
                throw new Error('Hindsight did not start in time');
            }
            await new Promise(resolve => setTimeout(resolve, CHECK_INTERVAL));
        }
        if (start !== this.#starts) {
            return;
        }
        this.#connection = connection;
        console.info('Memory: Hindsight is ready.');
    }

    /** Stops the server, and waits until its database is closed. */
    async stop() {
        const child = this.#process;
        this.#starts++;
        this.#connection = null;
        this.#failure = '';
        if (child) {
            console.info('Memory: Waiting for Hindsight to close its database.');
            await this.#end(child);
        }
        await this.#starting;
    }

    /**
     * @param {import('node:child_process').ChildProcess} child Process
     * @returns {Promise<void>} When it has ended
     */
    #end(child) {
        return new Promise(resolve => {
            child.once('exit', () => resolve()).once('error', () => resolve());
            child.stdin.end();
        });
    }
}
