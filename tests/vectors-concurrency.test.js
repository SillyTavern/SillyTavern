import { jest, test, expect } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const embed = jest.fn();
jest.unstable_mockModule('../src/vectors/embedding.js', () => ({
    getTransformersBatchVector: embed,
    getTransformersVector: async () => [1, 0],
}));

const { router } = await import('../src/endpoints/vectors.js');

async function request(vectors, route, items) {
    const handler = router.stack.find(layer => layer.route?.path === route).route.stack[0].handle;
    const req = { user: { directories: { vectors } }, body: { source: 'transformers', collectionId: 'chat', items }, query: {} };
    const res = { json: value => value, sendStatus: status => status };
    return handler(req, res);
}

test('overlapping inserts retain both items when the first embedding finishes last', async () => {
    const vectors = await fs.mkdtemp(path.join(os.tmpdir(), 'st-vectors-'));
    let start, release;
    const started = new Promise(resolve => { start = resolve; });
    const delayed = new Promise(resolve => { release = resolve; });
    embed.mockImplementationOnce(() => {
        start();
        return delayed;
    }).mockResolvedValue([[0, 1]]);

    const first = request(vectors, '/insert', [{ hash: 1, text: 'one', index: 0 }]);
    try {
        await started;
        const second = await request(vectors, '/insert', [{ hash: 2, text: 'two', index: 1 }]);
        release([[1, 0]]);
        expect(await first).toBe(200);
        expect(second).toBe(200);
        const hashes = await request(vectors, '/list');
        expect(hashes.sort()).toEqual([1, 2]);
    } finally {
        release([[1, 0]]);
        await first;
        await fs.rm(vectors, { recursive: true, force: true });
    }
});
