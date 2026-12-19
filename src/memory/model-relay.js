import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import fetch from 'node-fetch';

import { setAdditionalHeadersByType } from '../additional-headers.js';
import { CHAT_COMPLETION_SOURCES, SETTINGS_FILE, TEXTGEN_TYPES } from '../constants.js';
import { router as chatCompletionsRouter } from '../endpoints/backends/chat-completions.js';
import { resolveApiServer } from '../endpoints/backends/text-completions.js';
import { trimV1, tryParse } from '../util.js';

/**
 * @typedef {object} MemoryModel The language model that the user chose for the memory. Contains no API keys
 * @property {string} profile Id of the Connection Profile that it comes from
 * @property {string} name Name of the profile
 * @property {'openai'|'textgenerationwebui'} api Kind of the connection
 * @property {Record<string, any>} request Fields of a generation request that describe the connection, without a prompt
 */

/** What describes a connection. Everything else in a request is about the reply, and has no meaning for the memory. */
const CONNECTION_FIELDS = {
    openai: [
        'chat_completion_source', 'model', 'secret_id', 'proxy', 'additional_parameters', 'custom_prompt_post_processing',
        'custom_url', 'custom_auth', 'custom_include_body', 'custom_exclude_body', 'custom_include_headers',
        'vertexai_auth_mode', 'vertexai_region', 'vertexai_express_project_id', 'azure_base_url', 'azure_deployment_name', 'azure_api_version',
        'zai_endpoint', 'siliconflow_endpoint', 'minimax_endpoint', 'pollinations_endpoint', 'workers_ai_account_id',
        'provider', 'quantizations', 'allow_fallbacks', 'use_fallback', 'middleout', 'nanogpt_provider', 'nanogpt_payg_override',
        // Only whether they are there. The browser knows which of them a model accepts.
        'temperature', 'max_completion_tokens',
        // As the API calls it. The browser knows that too.
        'reasoning_effort',
    ],
    textgenerationwebui: ['api_type', 'api_server', 'model', 'secret_id'],
};

/** Chat Completion sources that are known to accept `response_format: { type: 'json_object' }`. */
const JSON_SOURCES = [
    CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.OPENROUTER, CHAT_COMPLETION_SOURCES.DEEPSEEK,
    CHAT_COMPLETION_SOURCES.MISTRALAI, CHAT_COMPLETION_SOURCES.GROQ, CHAT_COMPLETION_SOURCES.FIREWORKS, CHAT_COMPLETION_SOURCES.XAI,
];
const JSON_TYPES = [TEXTGEN_TYPES.LLAMACPP, TEXTGEN_TYPES.VLLM, TEXTGEN_TYPES.OLLAMA, TEXTGEN_TYPES.TOGETHERAI, TEXTGEN_TYPES.OPENROUTER];
const JSON_FORMAT = { type: 'json_object' };

/** Text Completion services that keep their chat route somewhere else than `/v1`. */
const CHAT_ROUTES = { [TEXTGEN_TYPES.DREAMGEN]: '/api/openai/v1/chat/completions', [TEXTGEN_TYPES.MANCER]: '/oai/v1/chat/completions' };

/** Claude needs a limit, and Hindsight does not always send one. */
const DEFAULT_MAX_TOKENS = 8192;
const REQUEST_TIMEOUT = 5 * 60 * 1000;

/**
 * @param {any} value Choice of the user, from the browser
 * @returns {MemoryModel|null} The choice with only the fields that are needed, null if it can't be used
 */
export function parseModel(value) {
    const fields = Object.hasOwn(CONNECTION_FIELDS, value?.api) ? CONNECTION_FIELDS[value.api] : null;
    const { profile, name, api, request } = value ?? {};
    if (!fields || typeof profile !== 'string' || !profile || typeof name !== 'string' || !request || typeof request !== 'object') {
        return null;
    }
    return { profile, name, api, request: Object.fromEntries(fields.filter(x => request[x] !== undefined && request[x] !== null).map(x => [x, request[x]])) };
}

/**
 * Models that were not trained for a JSON mode like to wrap their answer.
 * @param {string} text Answer of the model
 * @returns {string} The JSON object in it, or the same text if there is none
 */
export function extractJson(text) {
    const candidates = [text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)];
    return candidates.find(x => tryParse(x) !== undefined) ?? text;
}

/**
 * @param {any} content Content of a message, as text or as a list of parts
 * @returns {string} Its text
 */
function getText(content) {
    return Array.isArray(content) ? content.filter(x => typeof x?.text === 'string').map(x => x.text).join('') : typeof content === 'string' ? content : '';
}

/**
 * Lets Hindsight use the language model of a Connection Profile. Hindsight only knows an address on this computer and a
 * password that changes with each start. The API key stays in the secrets of SillyTavern, which sends the request itself.
 */
export class ModelRelay {
    /** @type {import('node:http').Server|null} */
    #server = null;
    #password = '';
    /**
     * Connection that does not let anyone choose how much its model thinks
     * @type {Record<string, any>|null}
     */
    #thinksAlways = null;

    /**
     * @param {import('../users.js').UserDirectoryList} directories Folders of the user
     * @param {() => MemoryModel|null} getModel Gets the current choice of the user
     */
    constructor(directories, getModel) {
        this.directories = directories;
        this.getModel = getModel;
        /** Why the last request did not work, empty if it did */
        this.problem = '';
    }

    /**
     * @returns {Promise<{ url: string, password: string }>} Where it can be reached, and how
     */
    async start() {
        this.stop();
        this.#password = crypto.randomBytes(32).toString('hex');
        const app = express();
        app.use((request, response, next) => {
            const expected = Buffer.from(`Bearer ${this.#password}`);
            const actual = Buffer.from(request.headers.authorization ?? '');
            if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
                return response.status(401).send({ error: { message: 'Wrong password' } });
            }
            return next();
        });
        app.post('/v1/chat/completions', express.json({ limit: '50mb' }), (request, response, next) => this.#handle(request, response, next), chatCompletionsRouter);
        const server = await new Promise((resolve, reject) => {
            const result = app.listen(0, '127.0.0.1', () => resolve(result)).once('error', reject);
        });
        this.#server = server;
        return { url: `http://127.0.0.1:${server.address().port}/v1`, password: this.#password };
    }

    stop() {
        this.#server?.close();
        this.#server?.closeAllConnections();
        this.#server = null;
        this.problem = '';
    }

    /**
     * @param {import('express').Request} request Request of Hindsight
     * @param {import('express').Response} response Response
     * @param {import('express').NextFunction} next Goes on to the Chat Completion routes of SillyTavern
     */
    async #handle(request, response, next) {
        const { messages, temperature, max_completion_tokens, max_tokens = max_completion_tokens, response_format } = request.body ?? {};
        const isJson = !!response_format;
        // Read once. The user may choose another model in the meantime.
        const model = this.getModel();
        const prompt = { messages, temperature, max_tokens, stream: false };

        if (!Array.isArray(messages)) {
            return this.#fail(response, 'Not a chat request', 400);
        }
        if (!model) {
            return this.#fail(response, 'No connection is chosen for the memory', 400);
        }
        try {
            if (model.api === 'textgenerationwebui') {
                return this.#answer(response, await this.#generateWithTextCompletion(model.request, prompt, isJson), isJson);
            }
            request.body = this.#getChatCompletionBody(model.request, prompt, isJson);
            if (this.#thinksAlways === model.request) {
                delete request.body.reasoning_effort;
            }
        } catch (error) {
            return this.#fail(response, error.message);
        }

        // The routes that also write the replies know how to talk to each provider, and read the key from the secrets.
        request.user = /** @type {any} */ ({ directories: this.directories });
        request.url = '/generate';
        const { send } = response;
        response.send = data => {
            response.send = send;
            if (model.request.reasoning_effort && /bad request/i.test(data?.error?.message)) {
                // Some models always think, and refuse a request that says otherwise. The route does not tell the reason, so the
                // next try of Hindsight goes without it. If that is refused too, it was something else.
                this.#thinksAlways = request.body.reasoning_effort ? model.request : null;
            }
            return response.statusCode === 200 ? this.#answer(response, data, isJson) : this.#fail(response, data?.error?.message);
        };
        return next();
    }

    /**
     * @param {Record<string, any>} connection Connection
     * @param {object} prompt Messages and limits
     * @param {boolean} isJson Whether the answer has to be JSON
     * @returns {object} Body for the Chat Completion route
     */
    #getChatCompletionBody({ proxy, temperature, max_completion_tokens, ...connection }, prompt, isJson) {
        const source = connection.chat_completion_source;
        const body = { ...connection, ...prompt, use_sysprompt: true, include_reasoning: false };
        if (source === CHAT_COMPLETION_SOURCES.CLAUDE) {
            body.max_tokens ??= DEFAULT_MAX_TOKENS;
        }
        if (max_completion_tokens !== undefined) {
            body.max_completion_tokens = body.max_tokens;
            delete body.max_tokens;
        }
        if (temperature === undefined) {
            delete body.temperature;
        }
        if (proxy) {
            const preset = this.#readProxies().find(x => x?.name === proxy);
            if (!preset?.url) {
                throw new Error(`The proxy preset "${proxy}" does not exist any more`);
            }
            Object.assign(body, { reverse_proxy: preset.url, proxy_password: preset.password });
        }
        if (isJson && JSON_SOURCES.includes(source)) {
            // What the user added to the request themselves wins. JSON is also YAML.
            const own = connection.additional_parameters;
            body.additional_parameters = { ...own, include_body: own?.include_body || JSON.stringify({ response_format: JSON_FORMAT }) };
        }
        return body;
    }

    /** @returns {{ name: string, url: string, password: string }[]} Proxy presets. Their passwords are only kept in the settings */
    #readProxies() {
        const settings = tryParse(fs.readFileSync(path.join(this.directories.root, SETTINGS_FILE), 'utf8'));
        return Array.isArray(settings?.proxies) ? settings.proxies : [];
    }

    /**
     * Text Completion backends also have a route for chats, and know the template of their model.
     * @param {Record<string, any>} connection Connection
     * @param {object} prompt Messages and limits
     * @param {boolean} isJson Whether the answer has to be JSON
     * @returns {Promise<any>} Answer. Throws if it did not work
     */
    async #generateWithTextCompletion({ api_type, api_server, model, secret_id }, prompt, isJson) {
        const server = resolveApiServer(api_type, api_server)?.replace('localhost', '127.0.0.1');
        if (!server) {
            throw new Error('The connection for the memory has no address');
        }
        const headers = { 'Content-Type': 'application/json' };
        setAdditionalHeadersByType(headers, api_type, server, this.directories, secret_id);
        const response = await fetch(trimV1(server) + (CHAT_ROUTES[api_type] ?? '/v1/chat/completions'), {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...prompt, model: model || undefined, response_format: isJson && JSON_TYPES.includes(api_type) ? JSON_FORMAT : undefined }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT),
        });
        const text = await response.text();
        const data = tryParse(text);
        if (!response.ok || !data) {
            // Without the text of a refusal, because some services repeat the key in it.
            throw new Error([401, 403].includes(response.status) ? 'The API key was refused' : `${response.status} ${String(data?.error?.message ?? text).slice(0, 300)}`);
        }
        return data;
    }

    /**
     * Sends an answer in the form of OpenAI.
     * @param {import('express').Response} response Response
     * @param {any} data Answer in the form of the provider
     * @param {boolean} isJson Whether the answer has to be JSON
     */
    #answer(response, data, isJson) {
        const choice = data?.choices?.[0];
        const text = getText(choice?.message?.content) || getText(data?.message?.content) || getText(data?.content);
        if (data?.error || !text) {
            return this.#fail(response, data?.error ? data.error.message : 'The model gave an empty answer');
        }
        this.problem = '';
        return response.send({
            id: String(data.id ?? crypto.randomUUID()),
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: String(data.model ?? 'memory'),
            choices: [{ index: 0, finish_reason: choice?.finish_reason ?? 'stop', message: { role: 'assistant', content: isJson ? extractJson(text) : text } }],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, ...data.usage },
        });
    }

    /**
     * @param {import('express').Response} response Response
     * @param {string} [message] What went wrong
     * @param {number} [status] HTTP status
     */
    #fail(response, message, status = 502) {
        this.problem = message || 'The API answered with an error. The console of SillyTavern says more';
        return response.status(status).send({ error: { message: this.problem } });
    }
}
