import http from 'node:http';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { HindsightClient } from '../src/memory/hindsight.js';

/** Lists of a Hindsight server, with the same limits. */
let server;
let documents;
let facts;
let requests;
/** Runs after each page */
let afterPage;

beforeEach(async () => {
    requests = [];
    afterPage = () => { };
    documents = Array.from({ length: 2500 }, (_, i) => ({ id: `document-${i}`, tags: [`scope-${i % 3}`] }));
    facts = Array.from({ length: 5500 }, (_, i) => ({ id: `fact-${i}`, document_id: i % 2 ? `document-${i}` : null }));
    server = http.createServer((request, response) => {
        const { pathname, searchParams } = new URL(request.url, 'http://localhost');
        requests.push(request.url);
        const limit = Math.min(Number(searchParams.get('limit')), 1000);
        const start = Number(searchParams.get('cursor') ?? searchParams.get('offset') ?? 0);
        const all = pathname.endsWith('/documents') ? documents : facts;
        const end = start + limit;
        const answer = { items: all.slice(start, end), total: all.length, next_cursor: pathname.endsWith('/documents') && end < all.length ? String(end) : null };
        afterPage();
        response.setHeader('Content-Type', 'application/json').end(JSON.stringify(answer));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
});

afterEach(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
}));

const createClient = () => new HindsightClient(`http://127.0.0.1:${server.address().port}`, 'bank', '');

describe('lists with many pages', () => {
    test('all documents are found, in an order that does not change', async () => {
        const found = await createClient().listDocuments();
        expect([...found]).toEqual(documents.map(x => [x.id, x.tags[0]]));
        expect(requests).toHaveLength(3);
        expect(requests.every(x => x.includes('time_field=created_at'))).toBe(true);
    });

    test('all facts are found, the oldest first and without observations', async () => {
        const found = await createClient().listFacts();
        expect(found.map(x => x.id)).toEqual(facts.filter(x => x.document_id).map(x => x.id).reverse());
        expect(requests).toHaveLength(6 + 1);
    });

    test('nothing is missing if something is learned in between, and nothing is loaded twice', async () => {
        const old = facts.slice(0, 5000);
        facts = old;
        afterPage = () => { facts = [{ id: `new-${requests.length}`, document_id: 'new' }, ...facts]; };
        const found = new Set((await createClient().listFacts()).map(x => x.id));
        expect(old.filter(x => x.document_id && !found.has(x.id))).toEqual([]);
        expect(requests).toHaveLength(6);
    });

    test('nothing is missing if something is deleted in between', async () => {
        for (const count of [1, 500]) {
            const kept = facts.slice(count);
            afterPage = () => { facts = kept; };
            const found = new Set((await createClient().listFacts()).map(x => x.id));
            expect(kept.filter(x => x.document_id && !found.has(x.id))).toEqual([]);
        }
    });
});
