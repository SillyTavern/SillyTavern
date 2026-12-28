import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import express from 'express';

// chats.js reads these config values at module load. Environment variables take
// precedence over config.yaml, so the module imports without a config file.
process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'true';

/** @type {import('../src/endpoints/chats.js')} */
let chats;

beforeAll(async () => {
    chats = await import('../src/endpoints/chats.js');
});

/** Parses a query and evaluates it against the given messages and file name. */
function searchChat(query, messages, fileName = 'chat') {
    const evaluator = chats.createChatSearchEvaluator(chats.parseSearchQuery(query));
    evaluator.feedText(fileName, false);
    for (const mes of messages) {
        evaluator.feedText(mes, true);
    }
    return evaluator;
}

describe('parseSearchQuery', () => {
    test('splits plain terms into AND groups', () => {
        const parsed = chats.parseSearchQuery('foo bar');
        expect(parsed.positiveGroups).toEqual([['foo'], ['bar']]);
        expect(parsed.excludedTerms).toEqual([]);
        expect(parsed.isEmpty).toBe(false);
    });

    test('uppercase OR joins terms and binds tighter than AND', () => {
        const parsed = chats.parseSearchQuery('cat OR dog food');
        expect(parsed.positiveGroups).toEqual([['cat', 'dog'], ['food']]);
    });

    test('lowercase or is a literal term, not an operator', () => {
        const parsed = chats.parseSearchQuery('cat or dog');
        expect(parsed.positiveGroups).toEqual([['cat'], ['or'], ['dog']]);
    });

    test('quoted phrases become lowercase exact phrases', () => {
        const parsed = chats.parseSearchQuery('"Ancient Dragon"');
        expect(parsed.positiveGroups).toEqual([['ancient dragon']]);
    });

    test('unclosed quotes close automatically at the end of the input', () => {
        const parsed = chats.parseSearchQuery('"ancient dragon');
        expect(parsed.positiveGroups).toEqual([['ancient dragon']]);
    });

    test('excluded terms and phrases are collected separately', () => {
        const parsed = chats.parseSearchQuery('dragon -slayer -"red dragon"');
        expect(parsed.positiveGroups).toEqual([['dragon']]);
        expect([...parsed.excludedTerms].sort()).toEqual(['red dragon', 'slayer']);
    });

    test('empty and whitespace-only queries are empty', () => {
        for (const query of ['', '   ', '""']) {
            const parsed = chats.parseSearchQuery(query);
            expect(parsed.isEmpty).toBe(true);
            expect(parsed.positiveGroups).toEqual([]);
            expect(parsed.excludedTerms).toEqual([]);
        }
    });

    test('a standalone dash is a literal term', () => {
        const parsed = chats.parseSearchQuery('-');
        expect(parsed.positiveGroups).toEqual([['-']]);
        expect(parsed.excludedTerms).toEqual([]);
        expect(parsed.isEmpty).toBe(false);
    });

    test('dangling and consecutive OR become the literal term or', () => {
        expect(chats.parseSearchQuery('OR').positiveGroups).toEqual([['or']]);
        expect(chats.parseSearchQuery('OR foo').positiveGroups).toEqual([['or'], ['foo']]);
        expect(chats.parseSearchQuery('foo OR').positiveGroups).toEqual([['foo'], ['or']]);
        expect(chats.parseSearchQuery('foo OR OR bar').positiveGroups).toEqual([['foo'], ['or', 'bar']]);
    });

    test('an exclusion-only query is not empty', () => {
        const parsed = chats.parseSearchQuery('-spoiler');
        expect(parsed.positiveGroups).toEqual([]);
        expect(parsed.excludedTerms).toEqual(['spoiler']);
        expect(parsed.isEmpty).toBe(false);
    });

    test('target:content and target:title set the search scope', () => {
        expect(chats.parseSearchQuery('cat target:content').searchTarget).toBe('content');
        expect(chats.parseSearchQuery('cat target:title').searchTarget).toBe('title');
        expect(chats.parseSearchQuery('cat').searchTarget).toBeNull();
    });

    test('the target prefix and its value are case-insensitive', () => {
        expect(chats.parseSearchQuery('cat Target:Content').searchTarget).toBe('content');
        expect(chats.parseSearchQuery('cat TARGET:TITLE').searchTarget).toBe('title');
    });

    test('a target filter is not a search term', () => {
        const parsed = chats.parseSearchQuery('cat target:title dog');
        expect(parsed.positiveGroups).toEqual([['cat'], ['dog']]);
    });

    test('both targets together mean the default scope', () => {
        expect(chats.parseSearchQuery('cat target:title target:content').searchTarget).toBeNull();
    });

    test('invalid target values become literal terms', () => {
        for (const query of ['target:foo', 'target:', 'target:contents']) {
            const parsed = chats.parseSearchQuery(query);
            expect(parsed.searchTarget).toBeNull();
            expect(parsed.positiveGroups.flat()).toContain(query.toLowerCase());
        }
    });

    test('a target inside quotes stays part of the phrase', () => {
        const parsed = chats.parseSearchQuery('"target:title"');
        expect(parsed.searchTarget).toBeNull();
        expect(parsed.positiveGroups).toEqual([['target:title']]);
    });
});

describe('createChatSearchEvaluator', () => {
    test('matches implicit AND across different messages', () => {
        const evaluator = searchChat('sword shield', ['I found a sword', 'She raised her shield']);
        expect(evaluator.isMatch()).toBe(true);
        expect(evaluator.getMatchMessage()).toBe('I found a sword');
    });

    test('uppercase OR needs one of its operands plus the other groups', () => {
        expect(searchChat('cat OR dog food', ['I bought dog food']).isMatch()).toBe(true);
        expect(searchChat('cat OR dog food', ['I have a cat']).isMatch()).toBe(false);
    });

    test('lowercase or is a required term', () => {
        expect(searchChat('cat or dog', ['I have a cat']).isMatch()).toBe(false);
    });

    test('exact phrases match case-insensitively and keep their spaces', () => {
        expect(searchChat('"ancient dragon"', ['The Ancient Dragon roared']).isMatch()).toBe(true);
        expect(searchChat('"ancient dragon"', ['The dragon was ancient']).isMatch()).toBe(false);
    });

    test('unclosed quotes still match as phrases', () => {
        expect(searchChat('"ancient dragon', ['The ancient dragon']).isMatch()).toBe(true);
    });

    test('an excluded word disqualifies the chat even after a positive match', () => {
        const evaluator = searchChat('dragon -slayer', ['A mighty dragon', 'Enter the dragon slayer']);
        expect(evaluator.isMatch()).toBe(false);
        // The positive term was found, but the exclusion arrives later in the chat
        const partial = chats.createChatSearchEvaluator(chats.parseSearchQuery('dragon -slayer'));
        partial.feedText('A mighty dragon', true);
        expect(partial.isMatch()).toBe(true);
        expect(partial.canStopScanning()).toBe(false);
    });

    test('an excluded phrase disqualifies the chat', () => {
        expect(searchChat('dragon -"red dragon"', ['A blue dragon', 'A red dragon']).isMatch()).toBe(false);
    });

    test('an excluded word in the file name disqualifies the chat', () => {
        const evaluator = searchChat('dragon -archive', ['A dragon appears'], 'dragon_archive');
        expect(evaluator.isMatch()).toBe(false);
    });

    test('the file name can satisfy a positive term', () => {
        expect(searchChat('dragonslayer', ['Nothing here'], 'dragonslayer').isMatch()).toBe(true);
    });

    test('a file name hit is not reported as a match message', () => {
        const evaluator = searchChat('garden', [], 'garden');
        expect(evaluator.isMatch()).toBe(true);
        expect(evaluator.getMatchMessage()).toBeUndefined();
    });

    test('exclusion-only queries match chats without the excluded term', () => {
        expect(searchChat('-spoiler', ['Safe chat']).isMatch()).toBe(true);
        expect(searchChat('-spoiler', ['Contains spoiler']).isMatch()).toBe(false);
    });

    test('empty queries match everything', () => {
        expect(searchChat('', ['Any message at all']).isMatch()).toBe(true);
    });

    test('target:title ignores message text', () => {
        expect(searchChat('sword target:title', ['I found a sword'], 'quest').isMatch()).toBe(false);
        expect(searchChat('sword target:title', ['nothing relevant'], 'sword').isMatch()).toBe(true);
    });

    test('target:content ignores the file name', () => {
        expect(searchChat('sword target:content', ['I found a sword'], 'quest').isMatch()).toBe(true);
        expect(searchChat('sword target:content', ['nothing relevant'], 'sword').isMatch()).toBe(false);
    });

    test('exclusions follow the target scope', () => {
        // 'dog' only appears in messages, so a title-scoped query is not excluded by it
        expect(searchChat('cat -dog target:title', ['a dog barks'], 'cat').isMatch()).toBe(true);
        // a title-scoped exclusion still disqualifies through the file name
        expect(searchChat('cat -dog target:title', ['nothing'], 'dog cat').isMatch()).toBe(false);
        // a content-scoped exclusion ignores the file name
        expect(searchChat('cat -dog target:content', ['a cat'], 'dog').isMatch()).toBe(true);
    });

    test('a title-scoped query can stop scanning immediately', () => {
        const evaluator = chats.createChatSearchEvaluator(chats.parseSearchQuery('cat target:title'));
        expect(evaluator.canStopScanning()).toBe(true);
    });

    test('a title match is not reported as a match message', () => {
        const evaluator = searchChat('sword target:title', ['any message'], 'sword');
        expect(evaluator.isMatch()).toBe(true);
    });
});

describe('/api/chats/search operators', () => {
    let tmpDir;
    let server;
    let baseUrl;

    /** Writes a chat file with the given messages. A higher age makes the file older. */
    function writeChat(filePath, messages, age) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const header = { user_name: 'User', character_name: 'Char', chat_metadata: {} };
        const lines = messages.map((mes, index) => ({ name: index % 2 ? 'User' : 'Char', is_user: !!(index % 2), mes, send_date: '2026-01-01T00:00:00.000Z' }));
        fs.writeFileSync(filePath, [header, ...lines].map(line => JSON.stringify(line)).join('\n'));
        const time = new Date(Date.UTC(2026, 0, 31 - age));
        fs.utimesSync(filePath, time, time);
    }

    async function search(body) {
        const response = await fetch(`${baseUrl}/search`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        expect(response.status).toBe(200);
        return await response.json();
    }

    beforeAll(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-chat-search-operators-'));
        const directories = {
            characters: path.join(tmpDir, 'characters'),
            chats: path.join(tmpDir, 'chats'),
            groups: path.join(tmpDir, 'groups'),
            groupChats: path.join(tmpDir, 'group chats'),
        };
        Object.values(directories).forEach(directory => fs.mkdirSync(directory));
        fs.writeFileSync(path.join(directories.characters, 'Alice.png'), '');

        writeChat(path.join(directories.chats, 'Alice', 'quest.jsonl'), ['I found a sword.', 'The dragon roared.'], 3);
        writeChat(path.join(directories.chats, 'Alice', 'slayer.jsonl'), ['A mighty dragon.', 'Enter the dragon slayer.'], 2);
        writeChat(path.join(directories.chats, 'Alice', 'peace.jsonl'), ['Nothing happened.'], 1);

        const { router } = await import('../src/endpoints/chats.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { directories };
            next();
        });
        app.use(router);
        server = await new Promise(resolve => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('matches implicit AND across messages', async () => {
        const results = await search({ query: 'sword dragon', avatar_url: 'Alice.png' });
        expect(results.map(x => x.file_name)).toEqual(['quest']);
    });

    test('matches uppercase OR terms', async () => {
        const results = await search({ query: 'sword OR roses', avatar_url: 'Alice.png' });
        expect(results.map(x => x.file_name)).toEqual(['quest']);
        const both = await search({ query: 'sword OR dragon', avatar_url: 'Alice.png' });
        expect(both.map(x => x.file_name).sort()).toEqual(['quest', 'slayer']);
    });

    test('matches exact phrases only', async () => {
        const results = await search({ query: '"dragon slayer"', avatar_url: 'Alice.png' });
        expect(results.map(x => x.file_name)).toEqual(['slayer']);
        expect(await search({ query: '"dragon roared slayer"', avatar_url: 'Alice.png' })).toEqual([]);
    });

    test('excluded words remove chats even when they match earlier', async () => {
        const results = await search({ query: 'dragon -slayer', avatar_url: 'Alice.png' });
        expect(results.map(x => x.file_name)).toEqual(['quest']);
    });

    test('excluded words in chat file names remove chats', async () => {
        const results = await search({ query: '-peace', avatar_url: 'Alice.png' });
        expect(results.map(x => x.file_name).sort()).toEqual(['quest', 'slayer']);
    });

    test('an empty query returns all chats', async () => {
        const results = await search({ query: '', avatar_url: 'Alice.png' });
        expect(results.map(x => x.file_name).sort()).toEqual(['peace', 'quest', 'slayer']);
    });

    test('a dangling OR becomes a literal term and does not break the search', async () => {
        // 'peace OR' requires the literal substring 'or' somewhere, which no chat has
        expect(await search({ query: 'peace OR', avatar_url: 'Alice.png' })).toEqual([]);
        // 'sword OR' matches quest, because 'sword' itself contains the substring 'or'
        expect((await search({ query: 'sword OR', avatar_url: 'Alice.png' })).map(x => x.file_name)).toEqual(['quest']);
    });

    test('target:title matches file names only', async () => {
        // 'sword' only appears inside quest's messages, not its file name
        expect(await search({ query: 'sword target:title', avatar_url: 'Alice.png' })).toEqual([]);
        expect((await search({ query: 'slayer target:title', avatar_url: 'Alice.png' })).map(x => x.file_name)).toEqual(['slayer']);
        // 'dragon' is in two chats' contents but in no file name
        expect(await search({ query: 'dragon target:title', avatar_url: 'Alice.png' })).toEqual([]);
    });

    test('target:content matches messages only', async () => {
        expect((await search({ query: 'sword target:content', avatar_url: 'Alice.png' })).map(x => x.file_name)).toEqual(['quest']);
        // 'peace' only appears in the peace chat's file name, not its messages
        expect(await search({ query: 'peace target:content', avatar_url: 'Alice.png' })).toEqual([]);
    });

    test('target filters follow exclusions into the chosen scope', async () => {
        // title scope: -peace removes the peace chat by file name, contents are not scanned
        expect((await search({ query: 'target:title -peace', avatar_url: 'Alice.png' })).map(x => x.file_name).sort()).toEqual(['quest', 'slayer']);
        // content scope: the file name 'peace' no longer disqualifies anything
        expect((await search({ query: '-peace target:content', avatar_url: 'Alice.png' })).map(x => x.file_name).sort()).toEqual(['peace', 'quest', 'slayer']);
    });
});
