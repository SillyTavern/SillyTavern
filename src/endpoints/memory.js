import path from 'node:path';
import express from 'express';
import sanitize from 'sanitize-filename';

import { HindsightError } from '../memory/hindsight.js';
import { installation } from '../memory/installation.js';
import { LocalHindsight } from '../memory/local-server.js';
import { ModelRelay, parseModel } from '../memory/model-relay.js';
import { MemoryService } from '../memory/service.js';
import { CHAT_MODE, PRIVATE_BY_DEFAULT } from '../memory/units.js';
import { requireAdminMiddleware } from '../users.js';
import { readSecret, SECRET_KEYS } from './secrets.js';

export const router = express.Router();

const MAX_QUERY_LENGTH = 2000;
const MAX_NOTE_LENGTH = 4000;
const MAX_TOKENS = 8000;
const SWITCHES = ['enabled', 'local', 'learn', 'extract', 'summarize', 'includeHidden'];
const MODES_OF_NEW_CHATS = [CHAT_MODE.SHARED, PRIVATE_BY_DEFAULT, CHAT_MODE.ISOLATED, CHAT_MODE.OFF];
const DELETED_CHATS = ['forget', 'keep', 'ask'];
const MAX_DECISIONS = 10000;
const LISTS = ['chat', 'known', 'all'];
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
                directory: path.resolve(directories.memory, 'hindsight'),
                relay: new ModelRelay(directories, getModel),
            }),
        });
        services.set(directories.root, service);
    }
    return service;
}

/** Stops everything that works in the background, before SillyTavern ends. */
export async function stopMemory() {
    await Promise.allSettled([installation.cancel(), ...[...services.values()].map(x => x.shutdown())]);
}

/**
 * Stops the memory of one user, before the user or the folders are deleted.
 * @param {import('../users.js').UserDirectoryList} directories Folders of the user
 */
export async function closeMemory(directories) {
    const service = services.get(directories.root);
    services.delete(directories.root);
    await service?.shutdown();
}

/**
 * @param {string} locale Language from the request
 * @returns {boolean} Whether dates can be written in it
 */
function isLanguage(locale) {
    try {
        return Intl.getCanonicalLocales(locale).length === 1;
    } catch {
        return false;
    }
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
        throw new BadRequest('Invalid chat');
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
        throw new BadRequest('Invalid server URL');
    }
    return text.replace(/\/+$/, '');
}

/**
 * Adds a route that works with the memories of the user.
 * @param {string} path Path
 * @param {(service: MemoryService, body: any, locals: Record<string, any>) => any} handler Returns the answer
 */
function addRoute(path, handler) {
    router.post(path, async (request, response) => {
        try {
            return response.send(await handler(getService(request), request.body ?? {}, response.locals) ?? { ok: true });
        } catch (error) {
            if (error instanceof BadRequest) {
                return response.status(400).send({ error: error.message });
            }
            console.error('Memory:', error.message);
            // Never the status of Hindsight itself. A 401 would look like the login of SillyTavern.
            return response.status(error instanceof HindsightError ? 502 : 500).send({ error: error instanceof HindsightError ? error.message : 'Could not access memories. Check the server console.' });
        }
    });
}

router.post('/status', async (request, response, next) => {
    // Only administrators can do something about the installation.
    response.locals.canInstall = request.user.profile.admin && installation.isAllowed;
    next();
});

addRoute('/status', async (service, { chat }, { canInstall }) => ({
    ...await service.getStatus(parseChat(chat)),
    installation: { ...await installation.getState(), canInstall },
}));

router.use('/installation', requireAdminMiddleware, (_request, response, next) => {
    return installation.isAllowed ? next() : response.sendStatus(403);
});

const stopAll = () => Promise.all([...services.values()].map(x => x.local?.stop()));

addRoute('/installation/install', () => installation.install(stopAll, () => services.forEach(x => x.wake())));

addRoute('/installation/cancel', () => installation.cancel());

addRoute('/installation/remove', () => installation.remove(stopAll));

addRoute('/open', (service, { chat }) => service.open(parseChat(chat)));

addRoute('/test', async (service, { url }) => ({ version: await service.testConnection(parseUrl(url)) }));

addRoute('/settings', async (service, { url, newChats, deletedChats, canSwitch, ...others }) => {
    const isSaved = await service.updateSettings({
        ...Object.fromEntries(SWITCHES.filter(x => typeof others[x] === 'boolean').map(x => [x, others[x]])),
        ...(MODES_OF_NEW_CHATS.includes(newChats) ? { newChats } : {}),
        ...(DELETED_CHATS.includes(deletedChats) ? { deletedChats } : {}),
        ...(url !== undefined ? { url: parseUrl(url) } : {}),
    }, { canSwitch: canSwitch === true });
    return { isSaved };
});

addRoute('/model', (service, { model: choice }) => {
    const model = parseModel(choice);
    if (choice && !model) {
        throw new BadRequest('Invalid connection');
    }
    return service.setModel(model);
});

addRoute('/recall', (service, { chat, persona, query, conversation = '', contextStart, maxTokens, withPinned }) => {
    const ref = parseChat(chat);
    if (!ref || typeof query !== 'string' || typeof conversation !== 'string' || !Number.isInteger(contextStart) || !(maxTokens > 0)) {
        throw new BadRequest('Invalid search');
    }
    return service.recall({ chat: ref, persona: String(persona), query: query.slice(-MAX_QUERY_LENGTH), conversation: conversation.slice(-MAX_QUERY_LENGTH), contextStart, maxTokens: Math.min(maxTokens, MAX_TOKENS), withPinned: withPinned === true });
});

addRoute('/list', (service, { chat, persona, from, limit, isQuick, search, owner, onlyPinned, names, locale }) => {
    const isLimit = limit === undefined || (Number.isInteger(limit) && limit > 0);
    const isLocale = locale === undefined || (typeof locale === 'string' && isLanguage(locale));
    if (!LISTS.includes(from) || !isLimit || !isLocale) {
        throw new BadRequest('Invalid list');
    }
    return service.list({
        chat: parseChat(chat), persona: String(persona), from, limit, locale,
        isQuick: isQuick === true, onlyPinned: onlyPinned === true,
        search: String(search ?? '').slice(0, MAX_QUERY_LENGTH), owner: String(owner ?? ''),
        names: Object.fromEntries(Object.entries(names ?? {}).filter(([, name]) => typeof name === 'string')),
    });
});

addRoute('/learn-chat', (service, { chat, learn }) => {
    const ref = parseChat(chat);
    if (!ref || typeof learn !== 'boolean') {
        throw new BadRequest('Invalid chat');
    }
    return service.setChatLearned(ref, learn);
});

addRoute('/relearn', async service => ({ count: await service.relearn() }));

addRoute('/cancel-learning', service => ({ count: service.cancelRequested() }));

addRoute('/decide-deleted', (service, { ids, keep }) => {
    if (!Array.isArray(ids) || ids.length > MAX_DECISIONS || !ids.every(x => typeof x === 'string') || typeof keep !== 'boolean') {
        throw new BadRequest('Invalid decision');
    }
    return service.decideDeleted(ids, keep);
});

/**
 * @param {any} id Id from the request
 * @returns {string} The id
 */
function parseId(id) {
    if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) {
        throw new BadRequest('Invalid memory id');
    }
    return id;
}

/**
 * @param {any} text Text from the request
 * @returns {string} Text that can be remembered
 */
function parseText(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_NOTE_LENGTH) {
        throw new BadRequest(`The memory text must have 1 to ${MAX_NOTE_LENGTH} characters.`);
    }
    return text.trim();
}

/**
 * @param {any} scope Scope from the request
 * @returns {import('../memory/store.js').MemoryNote['scope']} The scope
 */
function parseScope(scope) {
    if (!NOTE_SCOPES.includes(scope)) {
        throw new BadRequest('Invalid scope');
    }
    return scope;
}

addRoute('/forget', async (service, { id }) => ({ isFound: await service.forget(parseId(id)) }));

addRoute('/restore', (service, { id }) => ({ isFound: service.restore(parseId(id)) }));

addRoute('/note', async (service, { text, scope, isPinned, chat, persona }) => ({
    id: await service.addNote({ text: parseText(text), scope: parseScope(scope), isPinned: isPinned === true }, parseChat(chat), String(persona)),
}));

addRoute('/edit', async (service, { id, text, scope, isPinned, chat, persona }) => ({
    id: await service.edit(parseId(id), {
        ...(text !== undefined ? { text: parseText(text) } : {}),
        ...(scope !== undefined ? { scope: parseScope(scope) } : {}),
        ...(isPinned !== undefined ? { isPinned: isPinned === true } : {}),
    }, parseChat(chat), String(persona)),
}));

addRoute('/clear', service => service.clear());
