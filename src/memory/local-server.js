import { HindsightError } from './hindsight.js';
import { installation, startHelper } from './installation.js';

/** @typedef {{ url: string, key: string }} HindsightConnection */

/** A Hindsight server that SillyTavern starts for one user, and that ends together with it. */
export class LocalHindsight {
    /** @type {ReturnType<typeof startHelper>|null} */
    #helper = null;
    /** @type {HindsightConnection|null} */
    #connection = null;
    /** @type {Promise<void>|null} While it starts */
    #starting = null;
    /** Why it is not running, until someone was told */
    #failure = '';
    /** Changes when it is stopped, so that a start that is under way notices */
    #starts = 0;

    /**
     * @param {object} options
     * @param {string} options.directory Folder for the database and the log
     * @param {import('./model-relay.js').ModelRelay} options.relay Gives it a language model
     */
    constructor({ directory, relay }) {
        this.directory = directory;
        this.relay = relay;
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
        if ((await installation.getState()).state !== 'installed') {
            throw new Error('Hindsight is not installed');
        }
        const { url, password } = await this.relay.start();
        if (start !== this.#starts) {
            return this.relay.stop();
        }
        console.info('Memory: Hindsight is starting. Its log is in', this.directory);
        await new Promise((resolve, reject) => {
            const helper = this.#helper = startHelper(['run', '--data', this.directory], message => {
                if (message.type === 'ready' && start === this.#starts) {
                    this.#connection = { url: message.url, key: message.key };
                    console.info('Memory: Hindsight is ready.');
                    resolve();
                }
            }, {
                HINDSIGHT_API_LLM_PROVIDER: 'openai',
                HINDSIGHT_API_LLM_BASE_URL: url,
                HINDSIGHT_API_LLM_API_KEY: password,
                HINDSIGHT_API_LLM_MODEL: 'sillytavern',
                HINDSIGHT_API_SKIP_LLM_VERIFICATION: 'true',
            });
            helper.ended.then(problem => {
                this.#helper = null;
                this.#connection = null;
                this.relay.stop();
                start === this.#starts && console.warn('Memory:', problem);
                reject(new Error(problem || 'Hindsight has ended'));
            });
        });
    }

    /** Stops the server, and waits until its database is closed. */
    async stop() {
        this.#starts++;
        this.#connection = null;
        this.#failure = '';
        if (this.#helper) {
            console.info('Memory: Waiting for Hindsight to close its database.');
            this.#helper.stop();
            await this.#helper.ended;
        }
        await this.#starting;
    }
}
