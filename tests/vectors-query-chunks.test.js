import { jest, test, expect, beforeEach } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const embedSingle = jest.fn();
const embedBatch = jest.fn();
jest.unstable_mockModule('../src/vectors/embedding.js', () => ({
    getTransformersBatchVector: embedBatch,
    getTransformersVector: embedSingle,
}));

const { router } = await import('../src/endpoints/vectors.js');

async function request(vectors, route, body) {
    const handler = router.stack.find(layer => layer.route?.path === route).route.stack[0].handle;
    const req = { user: { directories: { vectors } }, body: { source: 'transformers', ...body }, query: {} };
    const res = { json: value => value, sendStatus: status => status };
    return handler(req, res);
}

async function withTempVectors(run) {
    const vectors = await fs.mkdtemp(path.join(os.tmpdir(), 'st-vectors-'));
    try {
        await run(vectors);
    } finally {
        await fs.rm(vectors, { recursive: true, force: true });
    }
}

beforeEach(() => {
    embedSingle.mockReset();
    embedBatch.mockReset();
});

test('keeps a single string searchText working', async () => {
    await withTempVectors(async vectors => {
        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1]]);
        expect(await request(vectors, '/insert', {
            collectionId: 'chat',
            items: [
                { hash: 1, text: 'alpha', index: 0 },
                { hash: 2, text: 'beta', index: 1 },
            ],
        })).toBe(200);

        embedSingle.mockResolvedValueOnce([1, 0]);
        const result = await request(vectors, '/query', {
            collectionId: 'chat', searchText: 'alpha', topK: 2, threshold: 0,
        });

        expect(embedSingle).toHaveBeenCalledWith('alpha');
        expect(embedBatch).toHaveBeenCalledTimes(1);
        expect(result.hashes[0]).toBe(1);
        expect(result.metadata.map(x => x.text)).toContain('alpha');
    });
});

test('embeds each query chunk and merges the best score per item', async () => {
    await withTempVectors(async vectors => {
        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1], [0.6, 0.8]]);
        await request(vectors, '/insert', {
            collectionId: 'chat',
            items: [
                { hash: 1, text: 'alpha', index: 0 },
                { hash: 2, text: 'beta', index: 1 },
                { hash: 3, text: 'gamma', index: 2 },
            ],
        });

        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1]]);
        const result = await request(vectors, '/query', {
            collectionId: 'chat', searchText: ['first chunk', 'second chunk'], topK: 2, threshold: 0,
        });

        expect(embedBatch).toHaveBeenLastCalledWith(['first chunk', 'second chunk']);
        expect(embedSingle).not.toHaveBeenCalled();
        expect(result.hashes).toHaveLength(2);
        expect([...result.hashes].sort()).toEqual([1, 2]);
    });
});

test('returns an item once when several query chunks match it', async () => {
    await withTempVectors(async vectors => {
        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1]]);
        await request(vectors, '/insert', {
            collectionId: 'chat',
            items: [
                { hash: 1, text: 'alpha', index: 0 },
                { hash: 2, text: 'beta', index: 1 },
            ],
        });

        embedBatch.mockResolvedValueOnce([[1, 0], [1, 0]]);
        const result = await request(vectors, '/query', {
            collectionId: 'chat', searchText: ['one', 'two'], topK: 1, threshold: 0,
        });

        expect(result.hashes).toEqual([1]);
        expect(result.metadata.map(x => x.text)).toEqual(['alpha']);
    });
});

test('applies the score threshold to metadata after merging query chunks', async () => {
    await withTempVectors(async vectors => {
        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1], [0.6, 0.8]]);
        await request(vectors, '/insert', {
            collectionId: 'chat',
            items: [
                { hash: 1, text: 'alpha', index: 0 },
                { hash: 2, text: 'beta', index: 1 },
                { hash: 3, text: 'gamma', index: 2 },
            ],
        });

        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1]]);
        const result = await request(vectors, '/query', {
            collectionId: 'chat', searchText: ['a', 'b'], topK: 3, threshold: 0.9,
        });

        expect(result.metadata.map(x => x.text).sort()).toEqual(['alpha', 'beta']);
        expect([...result.hashes].sort()).toEqual([1, 2, 3]);
    });
});

test('merges multi-collection query results across query chunks', async () => {
    await withTempVectors(async vectors => {
        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1]]);
        await request(vectors, '/insert', {
            collectionId: 'chat',
            items: [
                { hash: 1, text: 'alpha', index: 0 },
                { hash: 2, text: 'beta', index: 1 },
            ],
        });

        embedBatch.mockResolvedValueOnce([[1, 0]]);
        await request(vectors, '/insert', {
            collectionId: 'world',
            items: [{ hash: 3, text: 'lore', index: 0 }],
        });

        embedBatch.mockResolvedValueOnce([[1, 0], [0, 1]]);
        const result = await request(vectors, '/query-multi', {
            collectionIds: ['chat', 'world'], searchText: ['a', 'b'], topK: 5, threshold: 0,
        });

        expect([...result.chat.hashes].sort()).toEqual([1, 2]);
        expect(result.world.hashes).toEqual([3]);
    });
});

test('rejects an empty searchText with 400', async () => {
    await withTempVectors(async vectors => {
        expect(await request(vectors, '/query', {
            collectionId: 'chat', searchText: [], topK: 2, threshold: 0,
        })).toBe(400);
        expect(await request(vectors, '/query-multi', {
            collectionIds: ['chat'], searchText: '', topK: 2, threshold: 0,
        })).toBe(400);
    });
});
