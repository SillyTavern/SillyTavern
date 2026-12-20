/* eslint playwright/no-standalone-expect: "off", jest/no-standalone-expect: ["error", { "additionalTestBlockFunctions": ["onlyFake"] }] */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeHindsight } from './util/fake-hindsight.js';

// The memory service reads chats with chats.js, which reads these values when it is loaded.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

// Set this to the address of a disposable Hindsight server to run the same tests with a real one.
// Its language model has to turn every line into a fact, or the texts that the tests look for are not there.
const REAL_URL = process.env.HINDSIGHT_TEST_URL;
const URL = REAL_URL || 'http://hindsight.test';
// Its API key, if it needs one
const KEY = process.env.HINDSIGHT_TEST_KEY ?? '';
const WAIT_TIME = REAL_URL ? 60000 : 4000;
const onlyFake = REAL_URL ? test.skip : test;

jest.setTimeout(REAL_URL ? 180000 : 30000);

/** @type {typeof import('../src/memory/service.js').MemoryService} */
let MemoryService;
let root;
let directories;
/** @type {FakeHindsight} */
let server;
let services;
let clock;

beforeAll(async () => {
    ({ MemoryService } = await import('../src/memory/service.js'));
});

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-memory-'));
    directories = Object.fromEntries(['chats', 'groupChats', 'characters', 'memory'].map(x => [x, path.join(root, x)]));
    Object.values(directories).forEach(x => fs.mkdirSync(x));
    server = new FakeHindsight();
    services = [];
    clock = Date.parse('2026-01-01T00:00:00.000Z');
    jest.spyOn(console, 'warn').mockImplementation(() => { });
});

afterEach(async () => {
    for (const service of services) {
        await service.stop();
    }
    if (REAL_URL && services.length) {
        await services[0].clear();
        await services[0].stop();
    }
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

async function start({ settleTime = 0, enable = true, learningVersion = undefined } = {}) {
    const service = new MemoryService(/** @type {any} */ (directories), {
        settleTime, learningVersion, pollTime: REAL_URL ? 200 : 5, ...(REAL_URL ? { getApiKey: () => KEY } : { createClient: /** @type {any} */ (server.createClient) }),
    });
    services.unshift(service);
    if (enable) {
        await service.updateSettings({ enabled: true, local: false, url: URL, summarize: true });
    }
    return service;
}

async function until(check, waitTime = WAIT_TIME) {
    const end = Date.now() + waitTime;
    while (!await check()) {
        if (Date.now() > end) {
            throw new Error(`Waited too long for ${check}`);
        }
        await new Promise(resolve => setTimeout(resolve, REAL_URL ? 200 : 5));
    }
}

/** Waits until Hindsight has exactly what the chats contain, and all observations are written. */
async function finish(service) {
    service.wake();
    await until(async () => {
        const { waiting, deleting, problem } = await service.getStatus(null);
        return !waiting && !deleting && !problem && service.state.unconsolidated === 0;
    });
    const client = service.createClient(URL, service.state.bank, KEY);
    await until(async () => !await client.isConsolidating());
}

/** Like `finish`, if there are no summaries. It can be a lot to learn, so a slow computer gets more time. */
async function finishLearning(service, ready) {
    service.wake();
    await until(() => Object.values(service.state.documents).filter(x => x.state === 'ready').length === ready, Math.max(WAIT_TIME, 20000));
}

const says = (name, mes, persona = null) => ({
    name, mes, is_user: !!persona, is_system: false, send_date: new Date(clock += 60000).toISOString(),
    ...(persona ? { force_avatar: `/thumbnail?type=persona&file=${persona}` } : {}),
});
/** One exchange. The persona is `wolf.png` unless another one is given. */
const exchange = (question, answer, persona = 'wolf.png') => [says('Wolf', question, persona), says('Sera', answer)];

const getPath = ({ avatar, group, file }) => path.join(group ? directories.groupChats : path.join(directories.chats, avatar.replace('.png', '')), `${file}.jsonl`);

function save(ref, messages, metadata = {}) {
    fs.mkdirSync(path.dirname(getPath(ref)), { recursive: true });
    const header = { user_name: 'unused', character_name: 'unused', chat_metadata: { integrity: `id-${ref.avatar ?? ref.group}-${ref.file}`, ...metadata } };
    fs.writeFileSync(getPath(ref), [header, ...messages].map(x => JSON.stringify(x)).join('\n'));
}

const withMode = mode => ({ long_term_memory: { mode } });
const sera = file => ({ avatar: 'Sera.png', file });

/** Gets everything that is recalled, as one text. */
async function recall(service, chat, { persona = 'avatar:wolf.png', contextStart = 9999, query = 'Where is the harbor, the lighthouse, the cello or the amulet?' } = {}) {
    const { memories } = await service.recall({ chat, persona, query, contextStart, maxTokens: 4000 });
    return memories.map(x => x.text).join('\n');
}

/** Gets everything that the user sees in a list, one after the other. */
async function list(service, chat, from = 'chat', persona = 'avatar:wolf.png') {
    const { entries } = await service.list({ chat, persona, from });
    return entries.flatMap(({ facts, ...entry }) => facts.map(fact => ({ ...entry, ...fact })));
}

const findId = async (service, chat, text, from = 'chat') => (await list(service, chat, from)).find(x => x.text.includes(text)).id;

/**
 * Lets something happen after Hindsight has answered, but before the memory service gets to know the answer.
 * @param {import('../src/memory/service.js').MemoryService} service Memory service
 * @param {string} name Method of the client. Only its next call counts
 * @param {() => any} action What happens
 */
function duringNext(service, name, action) {
    const { createClient } = service;
    service.createClient = (...args) => {
        const client = createClient(...args);
        return Object.assign(Object.create(client), { [name]: async (...request) => {
            service.createClient = createClient;
            const answer = await client[name](...request);
            await action();
            return answer;
        } });
    };
}

describe('messages that change', () => {
    test('a removed swipe is not recalled, and comes back when it is selected again', async () => {
        const service = await start();
        const chat = sera('one');
        const first = exchange('Where do we meet?', 'At the harbor.');
        const second = exchange('And then?', 'We go home.');
        save(chat, first);
        await service.open(chat);
        save(chat, [...first, ...second]);
        await finish(service);
        expect(await recall(service, chat)).toContain('At the harbor.');

        const swiped = { ...first[1], mes: 'At the lighthouse.', send_date: says('', '').send_date };
        save(chat, [first[0], swiped, ...second]);
        // At once, before anything was deleted in Hindsight.
        expect(await recall(service, chat)).not.toContain('harbor');
        await finish(service);
        expect(await recall(service, chat)).toContain('At the lighthouse.');
        expect(await recall(service, chat)).not.toContain('harbor');

        save(chat, [...first, ...second]);
        await finish(service);
        expect(await recall(service, chat)).toContain('At the harbor.');
        expect(await recall(service, chat)).not.toContain('lighthouse');
    });

    test('edited and deleted messages are forgotten, also while SillyTavern was closed', async () => {
        const service = await start();
        const chat = sera('one');
        const messages = [...exchange('I lost my amulet.', 'I will look for it.'), ...exchange('I play the cello.', 'How nice.'), ...exchange('Bye.', 'See you.')];
        save(chat, messages);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        expect(await recall(service, chat)).toMatch(/amulet[^]*cello|cello[^]*amulet/);
        await service.stop();

        save(chat, [{ ...messages[0], mes: 'I lost my keys.' }, messages[1], ...messages.slice(4)]);
        const restarted = await start({ enable: false });
        expect(await recall(restarted, chat)).not.toMatch(/amulet|cello/);
        await finish(restarted);
        expect(await recall(restarted, chat)).not.toMatch(/amulet|cello/);
        expect(await recall(restarted, chat)).toContain('I lost my keys.');
    });

    test('the memories of a deleted chat are gone for the other chats', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        save(sera('two'), exchange('The harbor is closed.', 'What a pity.'));
        await service.open(sera('one'));
        await service.open(sera('two'));
        await finish(service);
        expect(await recall(service, sera('two'))).toContain('cello');

        fs.rmSync(getPath(sera('one')));
        expect(await recall(service, sera('two'))).not.toContain('cello');
        await finish(service);
        expect(await recall(service, sera('two'))).toContain('harbor');
        expect(await recall(service, sera('two'))).not.toContain('cello');
        expect(Object.keys(service.state.documents)).toHaveLength(1);
    });

    onlyFake('the last exchange of the open chat waits until the chat goes on', async () => {
        const service = await start({ settleTime: 60000 });
        const chat = sera('one');
        const first = exchange('Where do we meet?', 'At the harbor.');
        save(chat, first);
        await service.open(chat);
        await until(() => server.calls.includes('listDocuments'));
        save(chat, [first[0], { ...first[1], mes: 'At the lighthouse.' }, ...exchange('Okay.', 'Good.')]);
        await service.open(chat);
        await until(async () => (await service.getStatus(chat)).chat.ready === 1);
        expect(server.learned).toEqual(['Wolf: Where do we meet?\nSera: At the lighthouse.']);
        await service.open(null);
        await until(() => server.learned.length === 2);
    });

    test('what is in the prompt anyway is not recalled', async () => {
        const service = await start();
        const chat = sera('one');
        save(chat, [...exchange('I play the cello.', 'How nice.'), ...exchange('The harbor is closed.', 'What a pity.')]);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        const { memories } = await service.recall({ chat, persona: 'avatar:wolf.png', query: 'cello and harbor', contextStart: 2, maxTokens: 4000 });
        const facts = memories.filter(x => !x.isSummary).map(x => x.text).join('\n');
        expect(facts).not.toContain('harbor');
        expect(memories.map(x => x.text).join('\n')).toContain('cello');
        expect(await recall(service, chat, { contextStart: 0 })).toBe('');
    });
});

describe('observations', () => {
    onlyFake('nothing is deleted while an observation is being written', async () => {
        const service = await start();
        const chat = sera('one');
        const messages = [...exchange('I play the cello.', 'How nice.'), ...exchange('The harbor is closed.', 'What a pity.')];
        server.isConsolidationHeld = true;
        save(chat, messages);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await until(() => server.calls.includes('consolidate'));

        save(chat, messages.slice(2));
        service.wake();
        await until(() => server.calls.filter(x => x === 'isConsolidating').length > 3);
        expect(server.calls).not.toContain('deleteDocument');
        server.release();
        // Now there is an observation that quotes the deleted message. It must not be shown before it is gone.
        expect(await recall(service, chat)).not.toContain('cello');
        await finish(service);
        expect(await recall(service, chat)).not.toContain('cello');
        expect(await recall(service, chat)).toContain('harbor');
    });

    test('a swipe that is selected again after everything was summarized', async () => {
        const service = await start();
        const chat = sera('one');
        const question = says('Wolf', 'Where do we meet?', 'wolf.png');
        const harbor = says('Sera', 'At the harbor.');
        const lighthouse = { ...harbor, mes: 'At the lighthouse.' };
        const rest = exchange('I bring my cello.', 'Fine.');
        for (const [answer, right, wrong] of [[harbor, 'harbor', 'lighthouse'], [lighthouse, 'lighthouse', 'harbor'], [harbor, 'harbor', 'lighthouse']]) {
            save(chat, [question, answer, ...rest]);
            await service.open(chat);
            await service.setChatLearned(chat, true);
            await finish(service);
            const text = await recall(service, chat);
            expect(text).toContain(right);
            expect(text).toContain('cello');
            expect(text).not.toContain(wrong);
        }
        expect(Object.keys(service.state.documents)).toHaveLength(2);
    });

    onlyFake('a swipe that is selected again at once is not learned twice', async () => {
        const service = await start();
        const chat = sera('one');
        const first = exchange('Where do we meet?', 'At the harbor.');
        const rest = exchange('I bring my cello.', 'Fine.');
        save(chat, [...first, ...rest]);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        server.isConsolidationHeld = true;
        await until(() => server.calls.includes('consolidate'));
        save(chat, [first[0], { ...first[1], mes: 'At the lighthouse.' }, ...rest]);
        service.wake();
        // The exchange after it too, because it is learned with what was said before.
        await until(() => server.learned.length === 4);
        save(chat, [...first, ...rest]);
        service.wake();
        await service.getStatus(chat);
        server.release();
        await finish(service);
        expect(await recall(service, chat)).toMatch(/^(?=[^]*harbor)(?![^]*lighthouse)/);
        expect(server.learned).toHaveLength(4);
    });

    test('what two chats say stays if one of them is deleted, but not what only that one said', async () => {
        const service = await start();
        save(sera('one'), [...exchange('I play the cello.', 'How nice.'), ...exchange('I lost my amulet.', 'Oh.')]);
        save(sera('two'), [...exchange('I play the cello.', 'You told me.'), ...exchange('The harbor is closed.', 'What a pity.')]);
        for (const chat of [sera('one'), sera('two')]) {
            await service.open(chat);
            await service.setChatLearned(chat, true);
        }
        await finish(service);
        fs.rmSync(getPath(sera('one')));
        save(sera('new'), [says('Sera', 'Hello!')]);
        const isRight = /^(?=[^]*cello)(?=[^]*harbor)(?![^]*amulet)/;
        // At once, and after the summaries were written again
        expect(await recall(service, sera('new'))).toMatch(isRight);
        await finish(service);
        expect(await recall(service, sera('new'))).toMatch(isRight);
        fs.rmSync(getPath(sera('two')));
        expect(await recall(service, sera('new'))).toBe('');
        await finish(service);
        expect(await recall(service, sera('new'))).toBe('');
    });

    onlyFake('a chat that is deleted while SillyTavern is closed and Hindsight writes summaries', async () => {
        const first = await start();
        server.isConsolidationHeld = true;
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        save(sera('two'), exchange('The harbor is closed.', 'What a pity.'));
        await first.open(sera('one'));
        await first.open(sera('two'));
        await until(() => server.calls.includes('consolidate'));
        await first.stop();
        fs.rmSync(getPath(sera('one')));
        server.calls = [];
        const second = await start({ enable: false });
        second.wake();
        await until(() => server.calls.filter(x => x === 'isConsolidating').length > 3);
        expect(server.calls).not.toContain('deleteDocument');
        server.release();
        expect(await recall(second, sera('two'))).toMatch(/^(?=[^]*harbor)(?![^]*cello)/);
        await finish(second);
        expect(await recall(second, sera('two'))).toMatch(/^(?=[^]*harbor)(?![^]*cello)/);
        expect(JSON.stringify([...server.banks.values()].map(x => [...x.documents, ...x.observations]))).not.toContain('cello');
    });

    test('an observation is withheld if one of its sources belongs to another timeline', async () => {
        const service = await start();
        const start1 = exchange('The harbor is closed.', 'What a pity.');
        save(sera('one'), start1);
        await service.open(sera('one'));
        save(sera('one'), [...start1, ...exchange('I sold the amulet.', 'Oh no.')]);
        save(sera('branch'), start1, { main_chat: 'one' });
        await service.open(sera('branch'));
        await finish(service);
        const { memories, withheld } = await service.recall({ chat: sera('branch'), persona: 'avatar:wolf.png', query: 'harbor and amulet', contextStart: 9999, maxTokens: 4000 });
        expect(memories.map(x => x.text).join('\n')).toContain('harbor');
        expect(memories.map(x => x.text).join('\n')).not.toContain('amulet');
        expect(withheld).toBeGreaterThan(0);
    });
});

describe('who knows what', () => {
    test('memories belong to one character and one persona', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        save(sera('as juno'), exchange('I lost my amulet.', 'Oh.', 'juno.png'));
        save({ avatar: 'Nyx.png', file: 'one' }, exchange('The harbor is closed.', 'So?'));
        save({ group: 'both', file: 'one' }, exchange('The lighthouse is dark.', 'Scary.'));
        for (const chat of [sera('one'), sera('as juno'), { avatar: 'Nyx.png', file: 'one' }, { group: 'both', file: 'one' }]) {
            await service.open(chat);
        }
        save(sera('new'), [says('Sera', 'Hello!')]);
        await finish(service);

        const asWolf = await recall(service, sera('new'));
        expect(asWolf).toContain('cello');
        expect(asWolf).not.toMatch(/amulet|harbor|lighthouse/);
        const asJuno = await recall(service, sera('new'), { persona: 'avatar:juno.png' });
        expect(asJuno).toContain('amulet');
        expect(asJuno).not.toMatch(/cello|harbor|lighthouse/);
    });

    test('a branch knows its own past, but not how the original chat went on', async () => {
        const service = await start();
        const past = exchange('The harbor is closed.', 'What a pity.');
        save(sera('other'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('other'));
        save(sera('one'), past);
        await service.open(sera('one'));
        save(sera('branch'), past, { main_chat: 'one' });
        await service.open(sera('branch'));
        save(sera('one'), [...past, ...exchange('I sold the amulet.', 'Oh no.')]);
        save(sera('branch'), [...past, ...exchange('I climbed the lighthouse.', 'Wow.')], { main_chat: 'one' });
        await finish(service);

        const branch = await recall(service, sera('branch'));
        expect(branch).toContain('harbor');
        expect(branch).toContain('lighthouse');
        expect(branch).toContain('cello');
        expect(branch).not.toContain('amulet');
        const original = await recall(service, sera('one'));
        expect(original).toContain('amulet');
        expect(original).not.toContain('lighthouse');
        // The common past is learned once, not once for each branch.
        expect(Object.keys(service.state.documents)).toHaveLength(4);
    });

    test('the past of a deleted original stays for its branch', async () => {
        const service = await start();
        const past = exchange('The harbor is closed.', 'What a pity.');
        save(sera('one'), [...past, ...exchange('I sold the amulet.', 'Oh no.')]);
        await service.open(sera('one'));
        await service.setChatLearned(sera('one'), true);
        save(sera('branch'), past, { main_chat: 'one' });
        await service.open(sera('branch'));
        await finish(service);
        fs.rmSync(getPath(sera('one')));
        await finish(service);
        expect(await recall(service, sera('branch'))).toContain('harbor');
        save(sera('new'), [says('Sera', 'Hello!')]);
        expect(await recall(service, sera('new'))).toBe('');
    });

    test('an isolated chat keeps its memories, and does not know others', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        save(sera('alone'), exchange('I lost my amulet.', 'Oh.'), withMode('isolated'));
        save(sera('off'), exchange('The harbor is closed.', 'Oh.'), withMode('off'));
        for (const file of ['one', 'alone', 'off']) {
            await service.open(sera(file));
        }
        await service.addNote({ text: 'Wolf loves the lighthouse.', scope: 'global' }, null, 'avatar:wolf.png');
        await finish(service);
        expect(await recall(service, sera('alone'))).toMatch(/amulet/);
        expect(await recall(service, sera('alone'))).not.toMatch(/cello|lighthouse/);
        expect(await recall(service, sera('one'))).not.toMatch(/amulet|harbor/);
        expect(await recall(service, sera('one'))).toContain('lighthouse');
        expect(await recall(service, sera('off'))).toBe('');
        expect(Object.keys(service.state.documents)).toHaveLength(3);
    });

    test('a private chat knows the others, but nothing new is learned from it', async () => {
        const service = await start();
        const before = exchange('I play the cello.', 'How nice.');
        const secret = exchange('The harbor is my secret.', 'I will tell nobody.');
        const after = exchange('I bought an amulet.', 'Show me.');
        const withLearn = learn => ({ long_term_memory: { mode: 'shared', chat: 'id-Sera.png-one', learn } });
        save(sera('other'), exchange('I live in the lighthouse.', 'I know.'));
        save(sera('one'), before);
        await service.open(sera('other'));
        await service.open(sera('one'));
        await finish(service);

        save(sera('one'), [...before, ...secret], withLearn(false));
        await service.open(sera('one'));
        await finish(service);
        expect(await recall(service, sera('one'))).toMatch(/(?=[^]*cello)(?=[^]*lighthouse)/);
        expect(await recall(service, sera('other'))).toContain('cello');
        expect((await service.getStatus(sera('one'))).chat).toMatchObject({ mode: 'shared', learns: false, total: 2, ready: 1 });
        expect(Object.keys(service.state.documents)).toHaveLength(2);

        // What was private stays private when the chat is not any more, and in its branches.
        save(sera('one'), [...before, ...secret], withLearn(true));
        await service.open(sera('one'));
        save(sera('one'), [...before, ...secret, ...after], withLearn(true));
        await service.open(sera('one'));
        save(sera('branch'), [...before, ...secret], { ...withLearn(true), main_chat: 'one' });
        await service.open(sera('branch'));
        await finish(service);
        expect(await recall(service, sera('other'))).toMatch(/(?=[^]*cello)(?=[^]*amulet)/);
        expect(await recall(service, sera('branch'))).not.toContain('harbor');
        expect(Object.keys(service.state.documents)).toHaveLength(3);

        await service.setChatLearned(sera('one'), true);
        await finish(service);
        expect(await recall(service, sera('other'))).toContain('harbor');
    });

    test('a chat that is disabled keeps its memories, but nobody gets them until it is enabled again', async () => {
        const service = await start();
        const chat = sera('one');
        const before = [...exchange('I play the cello.', 'How nice.'), ...exchange('I live in the lighthouse.', 'I know.')];
        save(chat, before);
        save(sera('other'), exchange('I bought an amulet.', 'Show me.'));
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await service.open(sera('other'));
        await finish(service);
        const edited = await service.edit(await findId(service, chat, 'cello'), { text: 'Wolf plays the violin.' }, chat, 'avatar:wolf.png');
        expect(edited).toBeTruthy();
        await finish(service);
        const known = Object.keys(service.state.documents).sort();

        const during = exchange('The harbor is my secret.', 'I will tell nobody.');
        save(chat, [...before, ...during], withMode('off'));
        await service.open(chat);
        await finish(service);
        expect(Object.keys(service.state.documents).sort()).toEqual(known);
        expect(await recall(service, chat)).toBe('');
        expect(await recall(service, sera('other'), { query: 'violin lighthouse amulet' })).toMatch(/^(?=[^]*amulet)(?![^]*violin)(?![^]*lighthouse)/);
        expect(await list(service, chat, 'known')).toEqual([]);
        // The user can still find and delete them.
        expect((await list(service, chat)).map(x => x.text).join()).toMatch(/(?=[^]*violin)(?=[^]*lighthouse)/);
        expect((await service.getStatus(chat)).chat).toMatchObject({ mode: 'off', learns: false, total: 3, ready: 2 });

        // A message that is deleted takes its memories with it, as always.
        const left = [...before.slice(0, 2), ...during];
        save(chat, left, withMode('off'));
        await finish(service);
        expect(Object.keys(service.state.documents)).toHaveLength(3);

        save(chat, left, withMode('shared'));
        await service.open(chat);
        await finish(service);
        expect(await recall(service, sera('other'), { query: 'violin harbor amulet' })).toMatch(/^(?=[^]*violin)(?=[^]*amulet)(?![^]*harbor)/);
        expect(Object.keys(service.state.documents)).toHaveLength(3);

        save(chat, left, withMode('off'));
        await service.open(chat);
        await service.setChatLearned(chat, false);
        await finish(service);
        expect(Object.keys(service.state.documents)).toHaveLength(1);
    });

    onlyFake('nothing is sent from a chat that is disabled while it is learned', async () => {
        const chat = sera('one');
        const messages = Array.from({ length: 8 }, (_, i) => exchange(`Number ${i}.`, `Yes, ${i}.`)).flat();
        save(chat, messages);
        const service = await start();
        await service.open(chat);
        server.isLearningHeld = true;
        await service.setChatLearned(chat, true);
        await until(() => server.learned.length === 4);
        save(chat, messages, withMode('off'));
        await service.open(chat);
        server.release();
        await finish(service);
        expect(server.learned).toHaveLength(4);
        expect((await service.getStatus(chat)).requested).toBeNull();
    });

    onlyFake('what is private or forgotten is not sent as context of what follows', async () => {
        const service = await start();
        const chat = sera('one');
        const withLearn = learn => ({ long_term_memory: { mode: 'shared', chat: 'id-Sera.png-one', learn } });
        const messages = [];
        const goOn = async (learn, ...exchanges) => {
            for (const next of exchanges) {
                messages.push(...next);
                save(chat, messages, withLearn(learn));
                await service.open(chat);
                await finish(service);
            }
        };
        const getContext = text => server.documents.find(x => x.text.includes(text)).context;
        await goOn(true, exchange('I play the cello.', 'How nice.'));
        await goOn(false, [says('Wolf', 'The harbor is my secret.', 'wolf.png'), says('Nyx', 'I heard that.')]);
        save(chat, messages, withLearn(true));
        await service.open(chat);
        await goOn(true, exchange('I bought an amulet.', 'Show me.'));
        expect(server.documents.find(x => x.text.includes('bought'))).toMatchObject({ context: expect.stringContaining('cello'), people: { characters: ['Sera'] } });
        expect(getContext('bought')).not.toContain('harbor');

        await service.forget((await findId(service, chat, 'bought')).split('-')[0]);
        await goOn(true, exchange('Let us go.', 'Yes.'));
        expect(getContext('Let us go')).toBe('');
        // Everything is forgotten, but the chat goes on.
        await service.setChatLearned(chat, false);
        await goOn(true, exchange('Good night.', 'Sleep well.'));
        expect(getContext('Good night')).toBe('');
        await goOn(true, exchange('Good morning.', 'You are up.'));
        expect(getContext('Good morning')).toBe('Wolf: Good night.\nSera: Sleep well.');
    });

    test('what is private stays private when a message before it is edited', async () => {
        const service = await start();
        const before = exchange('I play the cello.', 'How nice.');
        const secret = exchange('The harbor is my secret.', 'I will tell nobody.');
        const withLearn = learn => ({ long_term_memory: { mode: 'shared', chat: 'id-Sera.png-one', learn } });
        save(sera('one'), before);
        await service.open(sera('one'));
        await finish(service);
        save(sera('one'), [...before, ...secret], withLearn(false));
        await service.open(sera('one'));
        await finish(service);
        save(sera('one'), [...before, ...secret], withLearn(true));
        await service.open(sera('one'));
        await finish(service);

        save(sera('one'), [{ ...before[0], mes: 'I play the violin.' }, before[1], ...secret], withLearn(true));
        await finish(service);
        expect(await recall(service, sera('one'))).toContain('violin');
        expect(await recall(service, sera('one'))).not.toContain('harbor');
        expect(server.learned.join()).not.toContain('harbor');
    });

    test('the user can keep the memories of a chat that is deleted', async () => {
        const service = await start();
        const deleteChats = async () => {
            ['one', 'alone'].forEach(x => fs.rmSync(getPath(sera(x))));
            return (await service.getStatus(null)).undecided;
        };
        const create = async () => {
            save(sera('one'), exchange('I play the cello.', 'How nice.'));
            save(sera('alone'), exchange('I lost my amulet.', 'Oh.'), withMode('isolated'));
            await service.open(sera('one'));
            await service.addNote({ text: 'The harbor is closed.', scope: 'chat' }, sera('one'), '');
            await service.open(sera('alone'));
            await finish(service);
        };
        save(sera('new'), [says('Sera', 'Hello!')]);
        await service.open(sera('new'));

        await create();
        await service.updateSettings({ deletedChats: 'ask' });
        await finish(service);
        const undecided = await deleteChats();
        expect(undecided).toMatchObject([{ avatar: 'Sera.png', file: 'one', count: 1 }]);
        await finish(service);
        expect(Object.keys(service.state.documents)).toHaveLength(1);
        expect(await recall(service, sera('new'))).toContain('cello');
        await service.decideDeleted(undecided.map(x => x.id), false);
        await finish(service);
        expect(await recall(service, sera('new'))).toBe('');

        expect(await service.forget('nothing')).toBe(false);
        await create();
        await finish(service);
        // Also if the chats are deleted before they are read again.
        await service.updateSettings({ deletedChats: 'keep' });
        expect(await deleteChats()).toEqual([]);
        const restarted = await start({ enable: false });
        await finish(restarted);
        const { memories } = await restarted.recall({ chat: sera('new'), persona: 'avatar:wolf.png', query: 'cello', contextStart: 0, maxTokens: 400 });
        expect(memories.map(x => x.sources[0])).toMatchObject(memories.map(() => ({ file: 'one', isDeleted: true })));
        expect(memories.length).toBeGreaterThan(0);

        // A new chat with the same name is another chat.
        save(sera('one'), [says('Sera', 'Hello!')]);
        await restarted.open(sera('one'));
        expect((await restarted.getStatus(sera('one'))).chat.total).toBe(0);
        await restarted.clear();
        expect(Object.keys(restarted.state.chats)).toHaveLength(2);
    });

    test.each(['forget', 'ask', 'keep'])('a chat that is deleted while SillyTavern is closed, if its memories are set to "%s"', async deletedChats => {
        const service = await start();
        await service.updateSettings({ deletedChats });
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        save(sera('new'), [says('Sera', 'Hello!')]);
        await service.open(sera('one'));
        await service.open(sera('new'));
        await finish(service);
        expect(await recall(service, sera('new'))).toContain('cello');
        await service.stop();

        fs.rmSync(getPath(sera('one')));
        const restarted = await start({ enable: false });
        await finish(restarted);
        expect((await restarted.getStatus(null)).undecided.map(x => x.file)).toEqual(deletedChats === 'ask' ? ['one'] : []);
        expect((await recall(restarted, sera('new'))).includes('cello')).toBe(deletedChats !== 'forget');
        expect(restarted.state.lastViews).toEqual({});
    });

    test('notes reach the scope they were written for', async () => {
        const service = await start();
        const nyx = { avatar: 'Nyx.png', file: 'one' };
        save(sera('one'), exchange('Hi.', 'Hello.'));
        save(nyx, exchange('Hi.', 'Yes?'));
        await service.addNote({ text: 'Everyone knows the harbor.', scope: 'global' }, null, '');
        await service.addNote({ text: 'Wolf has an amulet.', scope: 'persona' }, null, 'avatar:wolf.png');
        await service.addNote({ text: 'Sera plays the cello.', scope: 'character' }, sera('one'), '');
        await service.addNote({ text: 'They met at the lighthouse.', scope: 'relationship' }, sera('one'), 'avatar:wolf.png');
        await finish(service);
        expect(await recall(service, sera('one'))).toMatch(/(?=[^]*harbor)(?=[^]*amulet)(?=[^]*cello)(?=[^]*lighthouse)/);
        const asJuno = await recall(service, sera('one'), { persona: 'avatar:juno.png' });
        expect(asJuno).toMatch(/(?=[^]*harbor)(?=[^]*cello)/);
        expect(asJuno).not.toMatch(/amulet|lighthouse/);
        expect(await recall(service, nyx)).toMatch(/(?=[^]*harbor)(?=[^]*amulet)/);
        expect(await recall(service, nyx)).not.toMatch(/cello|lighthouse/);
    });
});

describe('what is learned', () => {
    test('old messages are only sent when the user asks for it', async () => {
        const service = await start();
        const chat = sera('old');
        const old = [...exchange('I play the cello.', 'How nice.'), ...exchange('The harbor is closed.', 'What a pity.')];
        save(chat, old);
        await service.open(chat);
        save(chat, [...old, ...exchange('I lost my amulet.', 'Oh.')]);
        await finish(service);
        expect(await recall(service, chat)).toContain('amulet');
        expect(await recall(service, chat)).not.toMatch(/cello|harbor/);
        expect((await service.getStatus(chat)).chat).toMatchObject({ mode: 'shared', learns: true, total: 3, wanted: 1, ready: 1, unlearned: 2 });

        await service.setChatLearned(chat, true);
        await finish(service);
        expect(await recall(service, chat)).toContain('cello');

        await service.setChatLearned(chat, false);
        expect(await recall(service, chat)).toBe('');
        await finish(service);
        expect(Object.keys(service.state.documents)).toHaveLength(0);
    });

    test('a new chat is learned from its beginning, even if it goes on before it is noticed', async () => {
        const service = await start();
        clock = Date.now();
        const chat = sera('new');
        save(chat, [...exchange('Where do we meet?', 'At the harbor.'), ...exchange('And then?', 'To the lighthouse.')]);
        await service.open(chat);
        await finish(service);
        expect(await recall(service, chat)).toContain('At the harbor.');
        expect(await recall(service, chat)).toContain('To the lighthouse.');

        await service.clear();
        save(sera('later'), [...exchange('Where is the cello?', 'In Kyoto.'), ...exchange('Really?', 'Yes.')]);
        await service.open(sera('later'));
        await finish(service);
        // These messages are newer than the last time everything was deleted, the ones of the other chat are not.
        expect(await recall(service, sera('later'))).toContain('In Kyoto.');
        expect(await recall(service, sera('later'))).not.toContain('harbor');
    });

    test('a single exchange can be forgotten', async () => {
        const service = await start();
        const chat = sera('one');
        save(chat, [...exchange('I play the cello.', 'How nice.'), ...exchange('The harbor is closed.', 'What a pity.')]);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        const { entries: list } = await service.list({ chat, persona: 'avatar:wolf.png', from: 'chat' });
        expect(list.map(x => x.facts.length)).toEqual([2, 2]);
        expect(list[1]).toMatchObject({ source: { first: 0, last: 1, isOpenChat: true }, state: 'ready' });
        await service.forget(list[1].source.id);
        expect(await recall(service, chat)).not.toContain('cello');
        await finish(service);
        expect(await recall(service, chat)).toContain('harbor');
        expect(await recall(service, chat)).not.toContain('cello');
    });
});

onlyFake('what was learned while SillyTavern was closed for long is not learned again', async () => {
    const first = await start();
    server.isLearningHeld = true;
    save(sera('one'), exchange('I play the cello.', 'How nice.'));
    await first.open(sera('one'));
    await until(() => Object.values(first.state.documents).some(x => x.state === 'retaining'));
    await first.stop();
    server.release();
    // Hindsight does not remember its finished work forever.
    server.banks.forEach(bank => bank.operations.clear());
    const second = await start({ enable: false });
    await finish(second);
    expect(await recall(second, sera('one'))).toContain('cello');
    expect(server.learned).toHaveLength(1);
});

describe('very many memories', () => {
    const date = Date.parse('2026-03-05T12:00:00.000Z');
    const isMira = i => i % 3 === 0;

    /** Learns 250 exchanges in two chats, without extracting anything. */
    async function startWithMany() {
        const service = await start();
        await service.updateSettings({ extract: false, summarize: false });
        for (const avatar of ['Mira.png', 'Sera.png']) {
            const numbers = Array.from({ length: 250 }, (_, i) => i).filter(i => isMira(i) === (avatar === 'Mira.png'));
            const messages = numbers.flatMap(i => exchange(`Number ${i} is ${i % 50 ? 'a key' : 'a lantern'}.`, `I see ${i}.`).map(x => ({ ...x, send_date: new Date(date + i * 60000).toISOString() })));
            save({ avatar, file: 'one' }, messages);
            await service.open({ avatar, file: 'one' });
            await service.setChatLearned({ avatar, file: 'one' }, true);
        }
        await finishLearning(service, 250);
        server.calls = [];
        return service;
    }
    const all = { chat: sera('one'), persona: 'avatar:wolf.png', from: /** @type {const} */ ('all') };
    const countCalls = () => server.calls.filter(x => x === 'listFacts').length;
    const getNumbers = entries => entries.map(x => Number(/Number (\d+)/.exec(x.facts.map(fact => fact.text).join())[1]));

    onlyFake('the first part is there before everything is counted, and nothing is asked for twice', async () => {
        const service = await startWithMany();
        const quick = await service.list({ ...all, limit: 20, isQuick: true });
        expect(getNumbers(quick.entries)).toEqual(Array.from({ length: 20 }, (_, i) => 249 - i));
        expect(quick).toMatchObject({ isComplete: false, hasMore: true, problem: '' });
        expect(countCalls()).toBeLessThanOrEqual(100);

        server.calls = [];
        const whole = await service.list({ ...all, limit: 20 });
        expect(whole.entries).toEqual(quick.entries);
        expect(whole).toMatchObject({ isComplete: true, hasMore: true, count: 500, owners: ['avatar:Mira.png', 'avatar:Sera.png'] });
        expect(countCalls()).toBe(1);
        expect(await service.list({ ...all, limit: 250, isQuick: true })).toMatchObject({ isComplete: true, hasMore: false, count: 500 });
        expect(countCalls()).toBe(1);

        // Only what is new is asked for.
        fs.appendFileSync(getPath(sera('one')), exchange('Number 999 is a key.', 'I see.').map(x => `\n${JSON.stringify({ ...x, send_date: new Date(date + 1e9).toISOString() })}`).join(''));
        await service.open(sera('one'));
        await finishLearning(service, 251);
        const { entries, count } = await service.list({ ...all, limit: 1 });
        expect([getNumbers(entries), count]).toEqual([[999], 502]);
        expect(countCalls()).toBe(2);
    });

    onlyFake('everything is searched, also what is not shown', async () => {
        const service = await startWithMany();
        const search = async options => {
            const { entries, count, hasMore } = await service.list({ ...all, limit: 2, isQuick: true, ...options });
            return { numbers: getNumbers(entries), count, hasMore };
        };
        expect(await search({ search: 'LANTERN number' })).toEqual({ numbers: [200, 150], count: 5, hasMore: true });
        expect(await search({ search: 'lantern', owner: 'avatar:Mira.png' })).toEqual({ numbers: [150, 0], count: 2, hasMore: false });
        // The names and the date are only in what the user sees about the source.
        const names = { 'avatar:Mira.png': 'Mira of the North', 'persona:avatar:wolf.png': 'Captain' };
        expect(await search({ search: 'lantern north captain mar 2026', names, locale: 'en' })).toEqual({ numbers: [150, 0], count: 2, hasMore: false });
        expect(await search({ search: 'nothing like this' })).toEqual({ numbers: [], count: 0, hasMore: false });

        const id = await findId(service, sera('one'), 'Number 100 ');
        await service.edit(id, { isPinned: true }, sera('one'), '');
        expect(await search({ onlyPinned: true })).toEqual({ numbers: [100], count: 1, hasMore: false });
        expect((await service.list({ ...all, limit: 1, search: 'nothing like this' })).pinned).toEqual(['Wolf: Number 100 is a lantern.']);
    });

    onlyFake('without Hindsight, what the user wrote is still there', async () => {
        const service = await startWithMany();
        await service.addNote({ text: 'The tower is old.', scope: 'global', isPinned: false }, sera('one'), '');
        server.isDown = true;
        const { entries, problem, isComplete } = await service.list({ ...all, limit: 20, isQuick: true });
        expect(entries.map(x => x.facts[0].text)).toEqual(['The tower is old.']);
        expect([problem, isComplete]).toEqual(['Hindsight can\'t be reached', true]);
    });
});

describe('what the user changes', () => {
    const chat = sera('one');
    const cello = () => exchange('I play the cello.', 'How nice.');
    const harbor = () => exchange('The harbor is closed.', 'What a pity.');

    async function startWith(...messages) {
        const service = await start();
        save(chat, messages.flat());
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        return service;
    }

    test('a corrected memory counts at once, and goes away with its message', async () => {
        const messages = [cello(), harbor(), exchange('Bye.', 'See you.')];
        const service = await startWith(...messages);
        const id = await findId(service, chat, 'cello');
        const newId = await service.edit(id, { text: 'Wolf plays the viola.' }, chat, '');
        expect(newId).not.toBe(id);
        expect(await recall(service, chat)).not.toContain('cello');
        expect((await list(service, chat)).find(x => x.id === newId)).toMatchObject({ text: 'Wolf plays the viola.', isEdited: true, isPinned: false, state: 'ready', source: { first: 0, last: 1 } });
        await finish(service);
        // The other thing that this exchange says stays.
        expect(await recall(service, chat)).toMatch(/(?=[^]*viola)(?=[^]*How nice)(?=[^]*harbor)/);
        expect(await recall(service, chat)).not.toContain('cello');
        expect(await service.edit(id, { text: 'Too late.' }, chat, '')).toBe('');
        expect((await service.getStatus(chat)).chat).toMatchObject({ total: 3, wanted: 3, ready: 3 });

        // A branch contains the same exchange, so it knows the same.
        save(sera('branch'), messages.slice(0, 2).flat(), { main_chat: 'one' });
        await service.open(sera('branch'));
        await finish(service);
        expect(await recall(service, sera('branch'))).toContain('viola');
        fs.rmSync(getPath(sera('branch')));

        save(chat, messages.slice(1).flat());
        expect(await recall(service, chat)).not.toMatch(/viola|How nice/);
        await finish(service);
        expect(JSON.stringify(service.state)).not.toContain('viola');
        expect(await list(service, chat)).toHaveLength(4);
    });

    onlyFake('a correction stays when something before it changes, and on another server', async () => {
        const messages = [exchange('Hello.', 'Hi.'), cello(), harbor()].flat();
        const service = await startWith(messages);
        await service.edit(await findId(service, chat, 'cello'), { text: 'Wolf plays the viola.' }, chat, '');
        await service.forget(await findId(service, chat, 'harbor'));
        save(chat, [{ ...messages[0], mes: 'Good evening.' }, ...messages.slice(1)]);
        await finish(service);
        expect(await recall(service, chat)).toMatch(/(?=[^]*evening)(?=[^]*viola)(?=[^]*pity)/);
        expect(await recall(service, chat)).not.toMatch(/cello|harbor/);

        await service.updateSettings({ url: 'http://other.test' }, { sendAgain: true });
        await finish(service);
        expect(await recall(service, chat)).toMatch(/(?=[^]*viola)(?=[^]*pity)/);
        expect(await recall(service, chat)).not.toMatch(/cello|harbor/);
        // Nobody has to pay a language model for a text that is written already.
        expect(server.documents.filter(x => x.text.includes('viola')).every(x => x.isVerbatim)).toBe(true);
    });

    test('what is forgotten can be brought back', async () => {
        const service = await startWith(cello(), harbor());
        const id = await findId(service, chat, 'cello');
        expect(await service.forget(id)).toBe(true);
        expect(await service.forget(id)).toBe(false);
        expect(await recall(service, chat)).not.toContain('cello');
        expect(await recall(service, chat)).toContain('harbor');
        await finish(service);
        expect(service.restore(id)).toBe(true);
        expect(service.restore(id)).toBe(false);
        await finish(service);
        expect(await recall(service, chat)).toContain('cello');
        expect((await list(service, chat)).map(x => x.text.split(': ')[1])).toEqual(['The harbor is closed.', 'What a pity.', 'I play the cello.', 'How nice.']);

        const note = await service.addNote({ text: 'Sera has an amulet.', scope: 'character' }, chat, '');
        await service.forget(note);
        expect(await list(service, chat, 'all')).toHaveLength(4);
        service.restore(note);
        expect(await findId(service, chat, 'amulet', 'known')).toBe(note);
    });

    test('what is pinned is always there, but only for who may know it', async () => {
        const service = await startWith(cello(), harbor());
        const pinned = await service.edit(await findId(service, chat, 'cello'), { isPinned: true }, chat, '');
        await service.addNote({ text: 'Wolf has an amulet.', scope: 'persona', isPinned: true }, chat, 'avatar:wolf.png');
        await finish(service);
        const ask = (persona, request) => service.recall({ chat, persona, query: 'Where is the harbor?', contextStart: 9999, maxTokens: 4000, withPinned: true, ...request });

        const { memories } = await ask('avatar:wolf.png');
        expect(memories.filter(x => x.isPinned).map(x => x.text)).toEqual([expect.stringContaining('cello'), 'Wolf has an amulet.']);
        expect(memories.filter(x => x.text.includes('cello') && !x.isSummary)).toEqual([expect.objectContaining({ id: pinned, isSummary: false, sources: [expect.objectContaining({ first: 0 })] })]);
        // Nothing was asked, or there is no space for more.
        expect((await ask('avatar:wolf.png', { query: '' })).memories).toHaveLength(2);
        expect((await ask('avatar:wolf.png', { maxTokens: 1 })).memories).toHaveLength(2);
        expect((await ask('avatar:juno.png', { query: '' })).memories.map(x => x.text)).toEqual([expect.stringContaining('cello')]);
        // A search finds what fits, and nothing else.
        expect((await ask('avatar:wolf.png', { query: '', withPinned: false })).memories).toEqual([]);
    });

    onlyFake('pinned memories do not need Hindsight, and the list says what is missing', async () => {
        const service = await startWith(cello(), harbor());
        await service.edit(await findId(service, chat, 'cello'), { isPinned: true }, chat, '');
        await finish(service);
        server.isDown = true;
        const request = { chat, persona: 'avatar:wolf.png', query: 'Where is the harbor?', contextStart: 9999, maxTokens: 4000 };
        expect(await service.recall({ ...request, withPinned: true })).toMatchObject({ memories: [{ text: 'Wolf: I play the cello.' }], problem: expect.stringContaining('reached') });
        await expect(service.recall(request)).rejects.toThrow('reached');
        // What was just loaded is still there. After a restart, it is not.
        const shown = { chat, persona: '', from: /** @type {const} */ ('chat') };
        expect(await service.list(shown)).toMatchObject({ problem: '', count: 4 });
        await service.stop();
        const { entries, problem } = await (await start({ enable: false })).list(shown);
        expect(problem).toContain('reached');
        expect(entries.map(x => x.source.first)).toEqual([0]);
    });

    test('something from a chat can be shared, and stays without the chat', async () => {
        const service = await startWith(cello(), harbor());
        const nyx = { avatar: 'Nyx.png', file: 'one' };
        save(nyx, exchange('Hi.', 'Yes?'));
        await service.open(nyx);
        await finish(service);
        const id = await service.edit(await findId(service, chat, 'cello'), { text: 'Wolf plays the cello.', scope: 'persona' }, nyx, 'avatar:juno.png');
        await finish(service);
        expect(await recall(service, nyx)).toContain('cello');
        expect(await recall(service, nyx, { persona: 'avatar:juno.png' })).not.toContain('cello');
        expect((await list(service, chat, 'all')).filter(x => x.text.includes('cello'))).toEqual([expect.objectContaining({ id, source: expect.objectContaining({ note: 'persona' }) })]);
        fs.rmSync(getPath(chat));
        await finish(service);
        expect(await recall(service, nyx)).toContain('cello');

        // A note keeps its id. Who it is about does not change with the open chat.
        const about = await service.addNote({ text: 'Sera is afraid of storms.', scope: 'character' }, chat, '');
        expect(await service.edit(about, { text: 'Sera loves storms.', scope: 'relationship' }, nyx, 'avatar:wolf.png')).toBe(about);
        expect(service.state.notes[about]).toMatchObject({ text: 'Sera loves storms.', scope: 'relationship', avatar: 'Sera.png', persona: 'avatar:wolf.png' });
        await finish(service);
        expect(await recall(service, nyx)).not.toContain('storms');
        expect(await service.edit(about, { scope: 'chat' }, null, '')).toBe('');
    });

    test('a list shows what a chat may know, or everything', async () => {
        const service = await startWith(cello());
        const nyx = { avatar: 'Nyx.png', file: 'one' };
        save(nyx, harbor());
        await service.open(nyx);
        await finish(service);
        await service.addNote({ text: 'Everyone has an amulet.', scope: 'global' }, null, '');
        await service.addNote({ text: 'Only here.', scope: 'chat' }, nyx, '');
        const getTexts = async (...args) => (await list(service, ...args)).map(x => x.text.split(': ').pop()).sort();
        expect(await getTexts(chat, 'chat')).toEqual(['How nice.', 'I play the cello.']);
        expect(await getTexts(chat, 'known')).toEqual(['Everyone has an amulet.', 'How nice.', 'I play the cello.']);
        expect(await getTexts(nyx, 'chat')).toEqual(['Only here.', 'The harbor is closed.', 'What a pity.']);
        expect(await getTexts(null, 'all')).toHaveLength(6);
        expect(await getTexts(null, 'known')).toEqual([]);
    });
});

describe('settings', () => {
    test('learning can be paused, and catches up after that', async () => {
        const service = await start();
        const chat = sera('one');
        const first = exchange('I play the cello.', 'How nice.');
        save(chat, first);
        await service.open(chat);
        await finish(service);
        await service.updateSettings({ learn: false });
        const second = exchange('I lost my amulet.', 'Oh.');
        save(chat, [...first, ...second]);
        service.wake();
        await until(async () => (await service.getStatus(chat)).waiting === 1);
        await new Promise(resolve => setTimeout(resolve, 100));
        expect((await service.getStatus(chat)).waiting).toBe(1);
        // What is known stays, and what is deleted still goes away.
        expect(await recall(service, chat)).toContain('cello');
        expect(await recall(service, chat)).not.toContain('amulet');
        save(chat, second);
        service.wake();
        await until(() => Object.keys(service.state.documents).length === 0);
        await service.updateSettings({ learn: true });
        await finish(service);
        expect(await recall(service, chat)).toContain('amulet');
    });

    test('a whole chat can be learned while new messages are not', async () => {
        const service = await start();
        await service.updateSettings({ learn: false });
        const chat = sera('one');
        const first = exchange('I play the cello.', 'How nice.');
        save(chat, first);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        expect(await recall(service, chat)).toContain('cello');
        save(chat, [...first, ...exchange('I lost my amulet.', 'Oh.')]);
        service.wake();
        await until(async () => (await service.getStatus(chat)).waiting === 1);
        expect((await service.getStatus(chat)).requested).toBeNull();
    });

    onlyFake('what means the same comes before what has the same words', async () => {
        const service = await start();
        const chat = sera('one');
        save(chat, [...exchange('My spaniel is called Pepper.', 'How nice.'), ...exchange('I got a letter today.', 'Oh.'), ...exchange('See you.', 'Bye.')]);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        const createClient = service.createClient;
        const ask = async scores => {
            service.createClient = /** @type {any} */ ((...args) => {
                const client = createClient(...args);
                return { ...client, recall: async (...query) => {
                    const { results, sourceFacts } = await client.recall(...query);
                    const find = word => results.find(x => x.type === 'world' && x.text.includes(word));
                    const letter = find('letter');
                    const pepper = find('Pepper');
                    return { sourceFacts, results: [{ ...letter, scores: scores?.[0] }, { ...pepper, scores: scores?.[1] }] };
                } };
            });
            // There is only space for one of them.
            const { memories } = await service.recall({ chat: sera('two'), persona: 'avatar:wolf.png', query: 'I miss my dog today.', contextStart: 0, maxTokens: 10 });
            return memories.map(x => x.text).join();
        };
        save(sera('two'), exchange('Hello.', 'Hi.'));
        await service.open(sera('two'));
        expect(await ask([{ semantic: 0.7, keyword: 0.4 }, { semantic: 0.8, keyword: null }])).toContain('Pepper');
        // Something that was only found by its words has no such score.
        expect(await ask([{ semantic: null, keyword: 0.4 }, { semantic: 0.8, keyword: null }])).toContain('Pepper');
        // Another version of Hindsight may not have scores at all.
        expect(await ask(null)).toContain('letter');
    });

    onlyFake('without a language model messages are kept as they are, and nothing is summarized', async () => {
        const service = await start();
        await service.updateSettings({ extract: false });
        const chat = sera('one');
        save(chat, exchange('I play the cello.', 'How nice.'));
        await service.open(chat);
        await until(async () => (await service.getStatus(chat)).chat.ready === 1);
        service.wake();
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(server.documents[0].isVerbatim).toBe(true);
        expect(server.calls).not.toContain('consolidate');
        expect(await recall(service, chat)).toBe('Wolf: I play the cello.\nSera: How nice.');
    });

    onlyFake('summaries can be turned off, also those that exist', async () => {
        const service = await start();
        const chat = sera('one');
        save(chat, exchange('I play the cello.', 'How nice.'));
        await service.open(chat);
        await finish(service);
        expect(await recall(service, chat)).toContain('Summary.');
        await service.updateSettings({ summarize: false });
        expect(await recall(service, chat)).toBe('Wolf: I play the cello.\nSera: How nice.');
    });

    test('the mode for new chats does not change the chats that exist', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await service.updateSettings({ newChats: 'isolated' });
        save(sera('two'), exchange('I lost my amulet.', 'Oh.'));
        await service.open(sera('two'));
        await service.updateSettings({ newChats: 'off' });
        save(sera('three'), exchange('The harbor is closed.', 'Oh.'));
        await service.open(sera('three'));
        save(sera('chosen'), exchange('The lighthouse is dark.', 'Oh.'), { long_term_memory: { mode: 'shared', chat: 'id-Sera.png-chosen' } });
        await service.open(sera('chosen'));
        await finish(service);
        const modes = await Promise.all(['one', 'two', 'three', 'chosen'].map(async x => (await service.getStatus(sera(x))).chat.mode));
        expect(modes).toEqual(['shared', 'isolated', 'off', 'shared']);
        expect(await recall(service, sera('one'))).toMatch(/(?=[^]*cello)(?=[^]*lighthouse)/);
        expect(await recall(service, sera('one'))).not.toMatch(/amulet|harbor/);
        expect(await recall(service, sera('two'))).not.toContain('cello');
        expect(await recall(service, sera('three'))).toBe('');
    });
});

describe('what the prompt gets', () => {
    onlyFake('the greeting is not learned, only sent along', async () => {
        const service = await start();
        const chat = sera('one');
        save(chat, [says('Sera', 'Welcome to the lighthouse!'), ...exchange('Thanks.', 'Sit down.'), ...exchange('I play the cello.', 'How nice.')]);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        expect(server.documents.map(x => [x.context, x.text]).sort()).toEqual([
            ['Sera: Welcome to the lighthouse!\nWolf: Thanks.\nSera: Sit down.', 'Wolf: I play the cello.\nSera: How nice.'],
            ['Sera: Welcome to the lighthouse!', 'Wolf: Thanks.\nSera: Sit down.'],
        ]);
        expect(server.documents[0].people).toEqual({ users: ['Wolf'], characters: ['Sera'] });
        expect(await recall(service, chat)).not.toContain('lighthouse');
    });

    onlyFake('an answer is learned again when the question before it changes', async () => {
        const service = await start();
        const chat = sera('one');
        const [first, second, third, fourth] = [exchange('Hello.', 'Coffee?'), exchange('Yes.', 'Here.'), exchange('I play the cello.', 'Nice.'), exchange('Bye.', 'Bye.')];
        save(chat, [...first, ...second, ...third, ...fourth]);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        expect(server.learned).toHaveLength(4);

        save(chat, [first[0], { ...first[1], mes: 'Tea?' }, ...second, ...third, ...fourth]);
        await finish(service);
        // The first one itself and the two that it was sent along with.
        expect(server.learned.slice(4).sort()).toEqual(['Wolf: Hello.\nSera: Tea?', 'Wolf: I play the cello.\nSera: Nice.', 'Wolf: Yes.\nSera: Here.']);
        expect(server.documents.map(x => x.context).slice(4).join()).not.toContain('Coffee');
    });

    onlyFake('what another persona said is not sent along', async () => {
        const service = await start();
        const chat = sera('one');
        save(chat, [...exchange('My name is secret.', 'I tell nobody.'), ...exchange('I play the cello.', 'How nice.', 'juno.png'), ...exchange('In Kyoto.', 'Far away.', 'juno.png')]);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        const contexts = Object.fromEntries(server.documents.map(x => [x.text.split('\n')[0], x.context]));
        expect(contexts['Wolf: I play the cello.']).toBe('');
        expect(contexts['Wolf: In Kyoto.']).toBe('Wolf: I play the cello.\nSera: How nice.');
    });

    onlyFake('the new message counts more than the conversation around it', async () => {
        const service = await start();
        await service.updateSettings({ summarize: false });
        const chat = sera('one');
        save(chat, ['a1', 'a2', 'a3', 'b1', 'b2'].map(x => says('Wolf', x, 'wolf.png')).flatMap(x => [x, says('Sera', 'Yes.')]));
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finishLearning(service, 5);
        const facts = [...server.banks.values()][0].documents;
        const find = names => ({ results: names.map(name => [...facts.values()].flatMap(x => x.facts).find(x => x.text === `Wolf: ${name}`)), sourceFacts: {} });
        const queries = [];
        service.createClient = (...args) => ({ ...server.createClient(...args), recall: async query => {
            queries.push(query);
            return query === 'new' ? find(['a1', 'a2', 'a3']) : find(['b1', 'a1', 'b2']);
        } });
        const getTexts = async (maxTokens, conversation) => (await service.recall({ chat, persona: 'avatar:wolf.png', query: 'new', conversation, contextStart: 9999, maxTokens })).memories.map(x => x.text.slice(-2));
        // Each of them has eight characters, so this is space for three.
        expect(await getTexts(7, 'old\nnew')).toEqual(['a1', 'a2', 'b1']);
        expect(queries).toEqual(['new', 'old\nnew']);
        expect(await getTexts(99, 'old\nnew')).toEqual(['a1', 'a2', 'a3', 'b1', 'b2']);
        expect(await getTexts(99, 'new')).toEqual(['a1', 'a2', 'a3']);
        expect(queries).toHaveLength(5);
    });

    onlyFake('the prompt gets a fact without the details that Hindsight adds', async () => {
        const service = await start();
        await service.updateSettings({ summarize: false });
        const chat = sera('one');
        save(chat, [says('Wolf', 'I play the cello. | When: 2026 | Involving: Wolf', 'wolf.png'), says('Sera', 'a | b')]);
        await service.open(chat);
        await finishLearning(service, 1);
        await service.addNote({ text: 'Tea | When: at five', scope: 'global' }, null, 'avatar:wolf.png');
        await finishLearning(service, 2);
        expect((await recall(service, chat)).split('\n').sort()).toEqual(['Sera: a | b', 'Tea | When: at five', 'Wolf: I play the cello.']);
        expect((await list(service, chat)).map(x => x.text)).toContain('Wolf: I play the cello.');
    });

    onlyFake('memories are in the order of their dates', async () => {
        const service = await start();
        await service.updateSettings({ summarize: false });
        const [older, newer] = [exchange('I work in a bakery.', 'Nice.'), exchange('I quit. I work in a library now.', 'Oh.')];
        save(sera('new'), newer);
        await service.open(sera('new'));
        await until(() => server.learned.length === 1);
        save(sera('old'), older);
        await service.open(sera('old'));
        await finishLearning(service, 2);
        expect(await recall(service, sera('new'))).toMatch(/bakery[^]*library/);
    });
});

describe('files that move or break', () => {
    onlyFake('a renamed chat and a renamed character keep their memories', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await service.addNote({ text: 'Sera likes the harbor.', scope: 'character' }, sera('one'), '');
        await finish(service);

        fs.renameSync(getPath(sera('one')), getPath(sera('two')));
        await service.open(sera('two'));
        await finish(service);
        fs.renameSync(path.join(directories.chats, 'Sera'), path.join(directories.chats, 'Serafina'));
        const renamed = { avatar: 'Serafina.png', file: 'two' };
        await service.open(renamed);
        await finish(service);
        expect(await recall(service, renamed)).toMatch(/(?=[^]*cello)(?=[^]*harbor)/);
        expect(server.learned).toHaveLength(2);
        expect(Object.keys(service.state.chats)).toHaveLength(1);
    });

    onlyFake('nothing is deleted when chats can not be read', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await finish(service);

        const content = fs.readFileSync(getPath(sera('one')), 'utf8');
        fs.writeFileSync(getPath(sera('one')), content.slice(0, -20));
        expect(await recall(service, sera('one'))).toBe('');
        fs.renameSync(directories.chats, `${directories.chats}-away`);
        service.wake();
        await until(() => service.problem);
        fs.renameSync(`${directories.chats}-away`, directories.chats);
        service.wake();
        await until(() => !service.problem);
        expect((await service.getStatus(null)).unreadable).toBe(1);
        expect(server.calls).not.toContain('deleteDocument');

        fs.writeFileSync(getPath(sera('one')), content);
        expect(await recall(service, sera('one'))).toContain('cello');
        expect(server.learned).toHaveLength(1);
    });

    test('a damaged memory file is not replaced', async () => {
        fs.writeFileSync(path.join(directories.memory, 'state.json'), '{"version":1');
        await expect(start()).rejects.toThrow();
        expect(fs.readFileSync(path.join(directories.memory, 'state.json'), 'utf8')).toBe('{"version":1');
    });
});

describe('a memory file that is lost or old', () => {
    const getFile = () => path.join(directories.memory, 'state.json');
    const one = sera('one');
    let cello, amulet, harbor, secret;

    beforeEach(() => {
        // Now, so that the chats have begun after memory was turned on
        clock = Date.now();
        cello = exchange('I play the cello.', 'How nice.');
        amulet = exchange('I lost my amulet.', 'Oh.');
        secret = exchange('The lighthouse is a secret.', 'I tell nobody.');
        harbor = exchange('The harbor is closed.', 'Too bad.');
    });

    /** Learns a chat, and stops. */
    async function learn(messages, change = async () => { }) {
        const service = await start();
        save(one, messages);
        await service.open(one);
        await service.setChatLearned(one, true);
        await finish(service);
        await change(service);
        await finish(service);
        await service.stop();
        return service;
    }

    /** Starts again and opens a chat, like a user who notices nothing. */
    async function startAgain(chat = one) {
        const service = await start({ enable: false });
        await service.open(chat);
        await finish(service);
        return service;
    }

    for (const [name, damage] of /** @type {const} */ ([
        ['empty', () => fs.writeFileSync(getFile(), '')],
        ['cut off', () => fs.truncateSync(getFile(), 300)],
        ['gone', () => fs.rmSync(getFile())],
    ])) {
        test(`if it is ${name}, everything that the user decided is still there`, async () => {
            const old = await learn([...cello, ...amulet, ...harbor], async service => {
                expect(await service.forget((await findId(service, one, 'amulet')).split('-')[0])).toBe(true);
                await service.edit(await findId(service, one, 'cello'), { text: 'Wolf plays the cello badly.' }, one, 'avatar:wolf.png');
                await service.addNote({ text: 'Wolf is afraid of storms.', scope: 'global', isPinned: true }, one, 'avatar:wolf.png');
            });
            damage();
            const count = server.learned.length;
            const service = await startAgain();
            expect(service.state).toMatchObject(JSON.parse(JSON.stringify({ bank: old.state.bank, settings: old.state.settings, notes: old.state.notes, corrections: old.state.corrections })));
            const text = await recall(service, one);
            expect(text).toMatch(/(?=[^]*cello badly)(?=[^]*harbor)(?=[^]*storms)/);
            expect(text).not.toMatch(/amulet|I play the cello/);
            expect(await service.getStatus(one)).toMatchObject({ lost: 0, outdated: 0 });
            expect(server.learned).toHaveLength(count);
        });
    }

    onlyFake('if it and Hindsight are lost together, nothing is learned again without asking', async () => {
        await learn([...cello, ...amulet], async service => {
            await service.forget((await findId(service, one, 'amulet')).split('-')[0]);
        });
        fs.writeFileSync(getFile(), '');
        server.banks.clear();
        server.learned = [];
        const service = await startAgain();
        expect(server.learned).toEqual([]);
        expect((await service.getStatus(one)).lost).toBe(1);
        expect(await service.relearn()).toBe(1);
        await finish(service);
        expect(server.learned.join()).toMatch(/^(?=[^]*cello)(?![^]*amulet)/);
    });

    test('an older backup does not cost the memories of newer chats', async () => {
        await learn(cello);
        const backup = fs.readFileSync(getFile());
        const service = await start({ enable: false });
        save(sera('two'), [...amulet, ...harbor]);
        await service.open(sera('two'));
        await finish(service);
        await service.stop();
        server.learned = [];

        // The archive is unpacked over the folder. Newer chats stay.
        fs.writeFileSync(getFile(), backup);
        const restored = await startAgain();
        expect(await recall(restored, one)).toMatch(/(?=[^]*cello)(?=[^]*amulet)(?=[^]*harbor)/);
        await restored.open(sera('two'));
        await finish(restored);
        expect(await recall(restored, one)).toContain('amulet');
        expect(server.learned).toEqual([]);
    });

    test('an older backup keeps who may know the newer chats, and what the user wrote since', async () => {
        await learn(cello, async service => { await service.addNote({ text: 'Wolf is afraid of storms.', scope: 'global' }, one, 'avatar:wolf.png'); });
        const backup = fs.readFileSync(getFile());
        const service = await start({ enable: false });
        await service.updateSettings({ newChats: 'isolated' });
        save(sera('two'), [...amulet, ...harbor]);
        await service.open(sera('two'));
        await service.addNote({ text: 'Wolf likes tea.', scope: 'global' }, one, 'avatar:wolf.png');
        await finish(service);
        await service.stop();

        fs.writeFileSync(getFile(), backup);
        const restored = await startAgain();
        expect(restored.state.settings.newChats).toBe('shared');
        expect(await recall(restored, one)).toMatch(/^(?=[^]*cello)(?=[^]*storms)(?=[^]*tea)(?![^]*(amulet|harbor))/);
        expect(await recall(restored, sera('two'))).toMatch(/(?=[^]*amulet)(?=[^]*harbor)/);
        // Only once. After that, it is a normal start.
        await restored.stop();
        console.warn.mockClear();
        await startAgain();
        expect(console.warn).not.toHaveBeenCalled();
    });

    test('an older backup does not bring back what was forgotten or private since', async () => {
        await learn([...cello, ...amulet]);
        const backup = fs.readFileSync(getFile());
        const service = await start({ enable: false });
        await service.open(one);
        await service.forget((await findId(service, one, 'amulet')).split('-')[0]);
        // Something private, and then it is learned from again
        const setLearn = learn => save(one, [...cello, ...amulet, ...secret], { long_term_memory: { learn } });
        setLearn(false);
        await finish(service);
        setLearn(true);
        await finish(service);
        await service.stop();
        server.learned = [];

        fs.writeFileSync(getFile(), backup);
        const restored = await startAgain();
        expect(await recall(restored, one)).toMatch(/^(?=[^]*cello)(?![^]*(amulet|secret))/);
        expect((await restored.getStatus(one)).lost).toBe(0);
        expect(await restored.relearn()).toBe(0);
        await finish(restored);
        expect(await recall(restored, one)).not.toMatch(/amulet|secret/);
        expect(server.learned).toEqual([]);

        // That is what this is for.
        await restored.setChatLearned(one, true);
        await finish(restored);
        expect(await recall(restored, one)).toMatch(/(?=[^]*amulet)(?=[^]*secret)/);
    });

    test('a deleted chat that is imported again stays private and forgotten where it was', async () => {
        const service = await start();
        save(one, [...cello, ...amulet]);
        await service.open(one);
        await service.setChatLearned(one, true);
        await finish(service);
        await service.forget((await findId(service, one, 'amulet')).split('-')[0]);
        const all = [...cello, ...amulet, ...secret, ...harbor];
        save(one, all.slice(0, 6), { long_term_memory: { learn: false } });
        await finish(service);
        save(one, all.slice(0, 6), { long_term_memory: { learn: true } });
        await finish(service);
        save(one, all, { long_term_memory: { learn: true } });
        await finish(service);
        expect(await recall(service, one)).toMatch(/^(?=[^]*cello)(?=[^]*harbor)(?![^]*(amulet|secret))/);

        fs.rmSync(getPath(one));
        await finish(service);
        expect(Object.keys(service.state.documents)).toEqual([]);

        save(sera('imported'), all, { long_term_memory: { learn: true } });
        await service.open(sera('imported'));
        await finish(service);
        expect(await recall(service, sera('imported'))).not.toMatch(/amulet|secret/);
    });
});

describe('changes while Hindsight is answering', () => {
    const chat = sera('one');
    const cello = () => exchange('I play the cello.', 'How nice.');
    const harbor = () => exchange('The harbor is closed.', 'What a pity.');

    async function startWith(messages) {
        const service = await start();
        save(chat, messages);
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await finish(service);
        return service;
    }

    test.each(/** @type {const} */ (['recall', 'list']))('%s: what is deleted, forgotten or made private in the meantime is not returned', async name => {
        const messages = [...cello(), ...harbor()];
        const service = await startWith(messages);
        const forgotten = (await findId(service, chat, 'harbor')).split('-')[0];
        await service.stop();
        const getAnswer = async () => {
            // Nothing that was loaded before
            save(chat, messages);
            const fresh = await start({ enable: false });
            return {
                service: fresh,
                get: () => name === 'recall' ? recall(fresh, chat) : list(fresh, chat, 'known').then(x => x.map(({ text }) => text).join('\n')),
            };
        };
        const changes = [
            () => save(chat, messages.slice(0, 2)),
            fresh => fresh.forget(forgotten),
            () => save(chat, messages, withMode('off')),
        ];
        const results = [];
        for (const change of changes) {
            const { service: fresh, get } = await getAnswer();
            duringNext(fresh, name === 'recall' ? 'recall' : 'listFacts', () => change(fresh));
            results.push(await get());
        }
        expect(results[0]).toMatch(/^(?=[^]*cello)(?![^]*harbor)/);
        expect(results[1]).toMatch(/^(?=[^]*cello)(?![^]*harbor)/);
        expect(results[2]).toBe('');
    });

    test('a list that gets longer has nothing twice and misses nothing', async () => {
        const all = Array.from({ length: 6 }, (_, i) => exchange(`Number ${i}.`, `Yes, ${i}.`));
        const service = await startWith(all.flat());
        const getPage = async limit => (await service.list({ chat, persona: '', from: 'chat', limit })).entries.map(x => x.facts[0].text);
        const shown = numbers => numbers.map(x => `Wolf: Number ${x}.`);
        expect(await getPage(2)).toEqual(shown([5, 4]));
        // Something on the first page and something on the next one
        for (const text of ['Number 4', 'Number 2']) {
            await service.forget((await findId(service, chat, text)).split('-')[0]);
        }
        expect(await getPage(4)).toEqual(shown([5, 3, 1, 0]));
        const found = await service.list({ chat, persona: '', from: 'chat', search: 'number' });
        expect(found).toMatchObject({ count: 4, hasMore: false });
    });

    onlyFake('a chat that is deleted while it is learned and SillyTavern is closed', async () => {
        const first = await start();
        server.isLearningHeld = true;
        save(chat, cello());
        await first.open(chat);
        await until(() => server.learned.length === 1);
        await first.stop();
        fs.rmSync(getPath(chat));
        const second = await start({ enable: false });
        second.wake();
        await until(() => server.calls.filter(x => x === 'getOperation').length > 3);
        server.release();
        await finish(second);
        expect([...server.banks.values()][0].documents.size).toBe(0);
        expect(server.learned).toHaveLength(1);
        expect(second.state.documents).toEqual({});
    });
});

describe('trouble with the server', () => {
    onlyFake('a document that was being learned is deleted after that, not before', async () => {
        const service = await start();
        server.isLearningHeld = true;
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await until(() => server.learned.length === 1);
        fs.rmSync(getPath(sera('one')));
        service.wake();
        await until(() => server.calls.filter(x => x === 'getOperation').length > 3);
        expect(server.calls).not.toContain('deleteDocument');
        server.release();
        await finish(service);
        expect([...server.banks.values()][0].documents.size).toBe(0);
    });

    onlyFake('learns again what never arrived, and deletes what nobody knows', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await finish(service);
        await service.stop();

        // SillyTavern was closed right before the request was sent, and Hindsight has a document of an older state.
        const [id] = Object.keys(service.state.documents);
        service.state.documents[id] = { state: 'retaining', tag: service.state.documents[id].tag, operation: 'never-arrived' };
        service.store.save();
        const [bank] = server.banks.values();
        bank.documents.clear();
        bank.documents.set('stranger', { tag: 'global', facts: [] });
        const restarted = await start({ enable: false });
        await finish(restarted);
        expect(server.learned).toHaveLength(2);
        expect([...bank.documents.keys()]).toEqual([id]);
    });

    onlyFake('goes on when the server is back', async () => {
        const service = await start();
        await until(() => server.calls.includes('listDocuments'));
        server.isDown = true;
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await until(() => service.problem);
        expect(await recall(service, sera('one'))).toBe('');
        server.isDown = false;
        await finish(service);
        expect(await recall(service, sera('one'))).toContain('cello');
    });

    onlyFake('nothing is learned again while everything is being deleted', async () => {
        const service = await start();
        const chat = sera('one');
        const first = exchange('I play the cello.', 'How nice.');
        save(chat, first);
        await service.open(chat);
        await finish(service);
        const { bank } = service.state;
        service.createClient = /** @type {any} */ ((...args) => {
            const client = server.createClient(...args);
            return { ...client, deleteBank: async () => {
                await client.deleteBank();
                // The chat goes on at this moment.
                save(chat, [...first, ...exchange('And the harp.', 'Even nicer.')]);
                await service.open(chat);
                await new Promise(resolve => setTimeout(resolve, 50));
            } };
        });
        await service.clear();
        await service.stop();
        expect(server.banks.has(`${URL} ${bank}`)).toBe(false);
    });

    onlyFake('if the database is gone, only the user decides whether the chats are learned again', async () => {
        const local = { isEmpty: false, isStarting: false, modelProblem: '', getConnection: () => ({ url: URL, key: '' }), stop: async () => { }, clear: async () => { local.isEmpty = true; } };
        const service = new MemoryService(/** @type {any} */ (directories), { settleTime: 0, pollTime: 5, createClient: /** @type {any} */ (server.createClient), createLocalServer: /** @type {any} */ (() => local) });
        services.unshift(service);
        await service.updateSettings({ enabled: true, local: true, summarize: true });
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await service.setChatLearned(sera('one'), true);
        await service.addNote({ text: 'The tower is old.', scope: 'global' }, sera('one'), '');
        await finish(service);
        const { bank } = service.state;
        server.learned = [];
        // For example after a backup was restored
        local.isEmpty = true;
        service.wake();
        await new Promise(resolve => setTimeout(resolve, 20));
        local.isEmpty = false;
        await finish(service);
        expect(service.state.bank).not.toBe(bank);
        // What the user wrote needs no language model.
        expect(server.learned).toEqual(['The tower is old.']);
        expect(await service.getStatus(sera('one'))).toMatchObject({ ready: 1, waiting: 0, lost: 1, chat: { total: 1, ready: 0 } });
        expect(await service.relearn()).toBe(1);
        await finish(service);
        expect(await service.getStatus(sera('one'))).toMatchObject({ ready: 2, lost: 0, chat: { ready: 1 } });
        await service.clear();
        expect(local.isEmpty).toBe(true);
    });

    onlyFake('another server starts without the memories, and the old one still has them', async () => {
        const service = await start();
        const first = exchange('I play the cello.', 'How nice.');
        save(sera('one'), first);
        await service.open(sera('one'));
        await finish(service);
        expect(await service.updateSettings({ url: 'http://elsewhere.test' })).toBe(false);
        expect(service.state.settings.url).toBe(URL);
        expect(await service.updateSettings({ url: 'http://elsewhere.test' }, { canSwitch: true })).toBe(true);
        await finish(service);
        await until(async () => (await service.getStatus(null)).lost === 1);
        expect(await recall(service, sera('one'))).toBe('');
        save(sera('one'), [...first, ...exchange('I lost my amulet.', 'Oh.')]);
        await finish(service);
        expect(await recall(service, sera('one'))).toMatch(/^(?=[^]*amulet)(?![^]*cello)/);
        expect(server.learned).toHaveLength(2);

        expect(await service.updateSettings({ url: URL }, { canSwitch: true })).toBe(true);
        await until(async () => (await service.getStatus(null)).lost === 1);
        expect(await recall(service, sera('one'))).toMatch(/^(?=[^]*cello)(?![^]*amulet)/);
        expect(await service.relearn()).toBe(1);
        await finish(service);
        expect(await recall(service, sera('one'))).toMatch(/(?=[^]*cello)(?=[^]*amulet)/);
        expect(server.learned).toHaveLength(3);
        expect(server.calls).not.toContain('setTag');
    });

    onlyFake('what another server keeps when all memories are deleted can be deleted later', async () => {
        const service = await start();
        save(sera('one'), exchange('I play the cello.', 'How nice.'));
        await service.open(sera('one'));
        await finish(service);
        const [bank] = server.banks.values();
        await service.updateSettings({ url: 'http://elsewhere.test' }, { canSwitch: true });
        await finish(service);
        await service.clear();
        expect((await service.getStatus(null)).otherServers).toEqual([URL]);
        expect(bank.documents.size).toBe(1);

        await service.updateSettings({ url: URL }, { canSwitch: true });
        await finish(service);
        await until(() => bank.documents.size === 0);
        await service.clear();
        expect((await service.getStatus(null)).otherServers).toEqual(['http://elsewhere.test']);
    });
});

describe('a better way to learn', () => {
    test('what was learned by an older version stays until the user wants to learn it again', async () => {
        const chat = sera('one');
        const first = exchange('I play the cello.', 'How nice.');
        const second = exchange('I lost my amulet.', 'Oh.');
        const old = await start({ learningVersion: 1 });
        save(chat, [...first, ...second]);
        await old.open(chat);
        await old.setChatLearned(chat, true);
        await finish(old);
        await old.stop();

        const service = await start({ learningVersion: 2, enable: false });
        await service.open(chat);
        const third = exchange('The harbor is closed.', 'Too bad.');
        save(chat, [...first, ...second, ...third]);
        await finish(service);
        expect(await service.getStatus(chat)).toMatchObject({ ready: 3, lost: 0, outdated: 2 });
        expect(await recall(service, chat)).toMatch(/(?=[^]*cello)(?=[^]*amulet)(?=[^]*harbor)/);

        // It still follows the chat.
        save(chat, [...first, ...third]);
        await finish(service);
        expect(await recall(service, chat)).not.toContain('amulet');
        expect((await service.getStatus(chat)).outdated).toBe(1);

        expect(await service.relearn()).toBe(1);
        await finish(service);
        expect(await recall(service, chat)).toContain('cello');
        expect((await service.getStatus(chat)).outdated).toBe(0);
        expect(await service.relearn()).toBe(0);
    });

    onlyFake('old versions are not given up while the language model does not work', async () => {
        const chat = sera('one');
        const messages = Array.from({ length: 20 }, (_, i) => exchange(`Number ${i} is a lantern.`, 'Oh.')).flat();
        save(chat, messages);
        const old = await start({ learningVersion: 1 });
        await old.open(chat);
        await old.setChatLearned(chat, true);
        await finish(old);
        await old.stop();

        const service = await start({ learningVersion: 2, enable: false });
        let isFailing = true;
        service.createClient = /** @type {any} */ ((...args) => {
            const client = server.createClient(...args);
            return { ...client, getOperation: async id => isFailing ? { status: 'failed', error: 'No credits' } : client.getOperation(id) };
        });
        await service.open(chat);
        expect(await service.relearn()).toBe(20);
        await until(async () => !!(await service.getStatus(chat)).error);
        await new Promise(resolve => setTimeout(resolve, 100));
        const { ready, waiting } = await service.getStatus(chat);
        expect(ready).toBeGreaterThan(10);
        expect(waiting).toBe(20);

        // It was asked for, so it goes on.
        isFailing = false;
        service.setModel(/** @type {any} */ ({ name: 'Another one' }));
        await finish(service);
        expect(await service.getStatus(chat)).toMatchObject({ ready: 20, outdated: 0, error: '' });
    });

    onlyFake('a whole chat is learned in the background, after new messages, and can be canceled', async () => {
        const chat = sera('one');
        const all = Array.from({ length: 12 }, (_, i) => exchange(`Number ${i} is a lantern.`, 'Oh.'));
        save(chat, all.flat());
        const service = await start();
        await service.open(chat);
        await finish(service);
        const before = await service.getStatus(chat);
        expect(before).toMatchObject({ requested: null, relearnTokens: 0, chat: { total: 12, unlearned: 12 } });
        // Two thirds of a page, and the instructions each time. Twice as much with summaries
        expect(before.chat.unlearnedTokens).toBeGreaterThan(12 * 2 * 4000);
        expect(before.chat.unlearnedTokens).toBeLessThan(12 * 2 * 4300);

        server.isLearningHeld = true;
        await service.setChatLearned(chat, true);
        await until(() => server.learned.length === 4);
        expect(await service.getStatus(chat)).toMatchObject({ requested: { done: 0, total: 12 }, waiting: 12, lost: 0, chat: { unlearned: 0, unlearnedTokens: 0 } });
        save(sera('two'), exchange('I play the cello.', 'How nice.').map(x => ({ ...x, send_date: new Date().toISOString() })));
        await service.open(sera('two'));
        server.isLearningHeld = false;
        server.release();
        server.isLearningHeld = true;
        await until(() => server.learned.length === 8);
        expect(server.learned[4]).toContain('cello');
        expect((await service.getStatus(chat)).requested).toEqual({ done: 4, total: 12 });

        // It goes on after a restart, and can still be canceled.
        await service.stop();
        const restarted = await start({ enable: false });
        await restarted.open(chat);
        expect((await restarted.getStatus(chat)).requested).toEqual({ done: 4, total: 12 });
        expect(restarted.cancelRequested()).toBe(5);
        expect(restarted.cancelRequested()).toBe(0);
        server.release();
        await finish(restarted);
        expect(server.learned).toHaveLength(8);
        expect(await restarted.getStatus(chat)).toMatchObject({ requested: null, ready: 8, waiting: 0, lost: 5, chat: { ready: 7, unlearned: 5 } });

        // The rest can be learned later.
        expect(await restarted.relearn()).toBe(5);
        await finish(restarted);
        expect(await restarted.getStatus(chat)).toMatchObject({ requested: null, ready: 13, lost: 0 });
        expect(server.learned).toHaveLength(13);
    });

    onlyFake('canceling keeps the old versions, and stops what fails', async () => {
        const chat = sera('one');
        save(chat, Array.from({ length: 8 }, (_, i) => exchange(`Number ${i} is a lantern.`, 'Oh.')).flat());
        const old = await start({ learningVersion: 1 });
        await old.open(chat);
        await old.setChatLearned(chat, true);
        await finish(old);
        await old.stop();
        const service = await start({ learningVersion: 2, enable: false });
        service.createClient = /** @type {any} */ ((...args) => ({ ...server.createClient(...args), getOperation: async () => ({ status: 'failed', error: 'No credits' }) }));
        await service.open(chat);
        expect((await service.getStatus(chat)).relearnTokens).toBeGreaterThan(0);
        await service.relearn();
        await until(async () => !!(await service.getStatus(chat)).error);
        service.cancelRequested();
        await until(() => !Object.values(service.state.documents).some(x => x.state === 'retaining'));
        const count = server.learned.length;
        const { ready, lost, requested } = await service.getStatus(chat);
        expect(requested).toBeNull();
        expect(ready).toBeGreaterThanOrEqual(4);
        expect(ready + lost).toBe(8);
        await new Promise(resolve => setTimeout(resolve, 60));
        expect(server.learned).toHaveLength(count);
        // Without a language model, it costs nothing.
        await service.updateSettings({ extract: false });
        expect((await service.getStatus(chat)).relearnTokens).toBe(0);
    });

    onlyFake('nothing that was requested is sent to another server', async () => {
        const chat = sera('one');
        save(chat, Array.from({ length: 6 }, (_, i) => exchange(`Number ${i} is a lantern.`, 'Oh.')).flat());
        const service = await start();
        server.isLearningHeld = true;
        await service.open(chat);
        await service.setChatLearned(chat, true);
        await until(() => server.learned.length === 4);
        await service.updateSettings({ url: 'http://elsewhere.test' }, { canSwitch: true });
        server.release();
        await until(async () => (await service.getStatus(chat)).lost === 6);
        expect(await service.getStatus(chat)).toMatchObject({ requested: null, waiting: 0 });
        expect(server.learned).toHaveLength(4);
    });

    onlyFake('nothing of a private chat is learned again', async () => {
        const chat = sera('one');
        const messages = exchange('I play the cello.', 'How nice.');
        save(chat, messages);
        const old = await start({ learningVersion: 1 });
        await old.open(chat);
        await finish(old);
        await old.stop();
        const service = await start({ learningVersion: 2, enable: false });
        save(chat, messages, { long_term_memory: { mode: 'shared', learn: false, chat: 'id-Sera.png-one' } });
        await service.open(chat);
        expect(await service.relearn()).toBe(0);
        expect(await recall(service, chat)).toContain('cello');
    });
});
