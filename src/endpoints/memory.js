import path from 'node:path';
import express from 'express';
import sanitize from 'sanitize-filename';

import { HindsightError } from '../memory/hindsight.js';
import { LocalHindsight } from '../memory/local-server.js';
import { ModelRelay, parseModel } from '../memory/model-relay.js';
import { MemoryService } from '../memory/service.js';
import { CHAT_MODE } from '../memory/units.js';
import { getConfigValue } from '../util.js';
import { readSecret, SECRET_KEYS } from './secrets.js';

export const router = express.Router();

const MAX_QUERY_LENGTH = 2000;
const MAX_NOTE_LENGTH = 4000;
const MAX_TOKENS = 8000;
const SWITCHES = ['enabled', 'local', 'learn', 'extract', 'summarize', 'includeHidden'];
const MODES_OF_NEW_CHATS = [CHAT_MODE.SHARED, CHAT_MODE.ISOLATED, CHAT_MODE.OFF];
const NOTE_SCOPES = ['global', 'persona', 'character', 'relationship', 'chat'];

/** @type {Map<string, MemoryService>} */
const services = new Map();

/**
 * @param {import('express').Request} request Request
 * @returns {MemoryService} Memories of the user
 */
function getService(request) {
    const { directories } = request.user;
    let service = services.get(directories.root);
    if (!service) {
        service = new MemoryService(directories, {
            getApiKey: () => readSecret(directories, SECRET_KEYS.HINDSIGHT),
            createLocalServer: getModel => new LocalHindsight({
                python: String(getConfigValue('memory.hindsightPython', '') ?? ''),
                directory: path.resolve(directories.memory, 'hindsight'),
                cacheDirectory: path.resolve(globalThis.DATA_ROOT, '_cache', 'hindsight'),
                relay: new ModelRelay(directories, getModel),
            }),
        });
        services.set(directories.root, service);
    }
    return service;
}

/** Stops everything that works in the background, before SillyTavern ends. */
export async function stopMemory() {
    await Promise.allSettled([...services.values()].map(x => x.shutdown()));
}

/** A request that can't be used. */
class BadRequest extends Error { }

/**
 * @param {any} value Chat from the request
 * @returns {import('../memory/store.js').ChatRef|null} The chat, null if there is none
 */
function parseChat(value) {
    if (!value) {
        return null;
    }
    const isName = name => typeof name === 'string' && name && sanitize(name) === name;
    const { avatar, group, file } = value;
    if (!isName(file) || !isName(group || avatar)) {
        throw new BadRequest('Not a chat');
    }
    return group ? { group, file } : { avatar, file };
}

/**
 * @param {any} value Address from the request
 * @returns {string} Address without a slash at the end
 */
function parseUrl(value) {
    const text = String(value ?? '').trim();
    const url = URL.canParse(text) ? new URL(text) : null;
    if (text && (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search)) {
        throw new BadRequest('Not an address');
    }
    return text.replace(/\/+$/, '');
}

/**
 * Adds a route that works with the memories of the user.
 * @param {string} path Path
 * @param {(service: MemoryService, body: any) => any} handler Returns the answer
 */
function addRoute(path, handler) {
    router.post(path, async (request, response) => {
        try {
            return response.send(await handler(getService(request), request.body ?? {}) ?? { ok: true });
        } catch (error) {
            if (error instanceof BadRequest) {
                return response.status(400).send({ error: error.message });
            }
            console.error('Memory:', error.message);
            // Never the status of Hindsight itself. A 401 would look like the login of SillyTavern.
            return response.status(error instanceof HindsightError ? 502 : 500).send({ error: error instanceof HindsightError ? error.message : 'The memories can not be read' });
        }
    });
}

addRoute('/status', (service, { chat }) => service.getStatus(parseChat(chat)));

addRoute('/open', (service, { chat }) => service.open(parseChat(chat)));

addRoute('/test', async (service, { url }) => ({ version: await service.testConnection(parseUrl(url)) }));

addRoute('/settings', async (service, { url, newChats, sendAgain, ...others }) => {
    const isSaved = await service.updateSettings({
        ...Object.fromEntries(SWITCHES.filter(x => typeof others[x] === 'boolean').map(x => [x, others[x]])),
        ...(MODES_OF_NEW_CHATS.includes(newChats) ? { newChats } : {}),
        ...(url !== undefined ? { url: parseUrl(url) } : {}),
    }, { sendAgain: sendAgain === true });
    return { isSaved };
});

addRoute('/model', (service, { model: choice }) => {
    const model = parseModel(choice);
    if (choice && !model) {
        throw new BadRequest('Not a connection');
    }
    return service.setModel(model);
});

addRoute('/recall', (service, { chat, persona, query, contextStart, maxTokens }) => {
    const ref = parseChat(chat);
    if (!ref || typeof query !== 'string' || !Number.isInteger(contextStart) || !(maxTokens > 0)) {
        throw new BadRequest('Not a recall');
    }
    return service.recall({ chat: ref, persona: String(persona), query: query.slice(-MAX_QUERY_LENGTH), contextStart, maxTokens: Math.min(maxTokens, MAX_TOKENS) });
});

addRoute('/list', async (service, { chat }) => ({ exchanges: await service.list(parseChat(chat) ?? { file: '' }) }));

addRoute('/learn-chat', (service, { chat, learn }) => {
    const ref = parseChat(chat);
    if (!ref || typeof learn !== 'boolean') {
        throw new BadRequest('Not a chat');
    }
    return service.setChatLearned(ref, learn);
});

addRoute('/forget', (service, { id }) => {
    if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) {
        throw new BadRequest('Not a memory');
    }
    return service.forget(id);
});

addRoute('/note', async (service, { text, scope, chat, persona }) => {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_NOTE_LENGTH || !NOTE_SCOPES.includes(scope)) {
        throw new BadRequest('Not a memory');
    }
    return { isSaved: await service.addNote(text.trim(), scope, parseChat(chat), String(persona)) };
});

addRoute('/clear', service => service.clear());
