import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { DataMaidService } = await import('../src/endpoints/data-maid.js');

describe('Loose files', () => {
    let root;
    let directories;
    const write = (name, content = 'x') => {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), content);
    };

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-maid-'));
        directories = Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, name]) => [key, path.join(root, name)]));
        Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
        const getCalls = name => ({ swipe_tool_calls: [{ tool_invocations: [{ blocks: [{ type: 'image', url: `/user/images/mcp/${name}.png` }, { type: 'file', url: `/user/files/${name}.csv` }] }] }] });
        write('chats/Ann/chat.jsonl', [{}, { mes: 'Hi', extra: getCalls('shown'), swipe_info: [{ extra: getCalls('other-swipe') }, {}] }].map(x => JSON.stringify(x)).join('\n'));
        for (const name of ['shown', 'other-swipe', 'loose']) {
            write(`user/images/mcp/${name}.png`);
            write(`user/files/${name}.csv`);
        }
    });

    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    test('do not include what tools returned in a chat', async () => {
        const { images, files } = await new DataMaidService('someone', directories).generateReport();
        expect(images.map(x => path.basename(x))).toEqual(['loose.png']);
        expect(files.map(x => path.basename(x))).toEqual(['loose.csv']);
    });
});
