import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readListing, TOUCHES_QUESTIONS } from '../public/scripts/extension-library/catalog.js';
import { DEFAULT_TAGS } from '../public/scripts/extension-library/tags.js';

const ROOT = fileURLToPath(new URL('../public/scripts/extensions', import.meta.url));
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(ROOT, ...parts), 'utf8'));
const builtIns = fs.readdirSync(ROOT, { withFileTypes: true })
    .filter(x => x.isDirectory() && x.name !== 'third-party' && fs.existsSync(path.join(ROOT, x.name, 'manifest.json'))).map(x => x.name);

describe('help of the built-in extensions', () => {
    test('every extension has a listing that says everything the library shows', () => {
        const problems = builtIns.flatMap(folder => {
            const { listing: file } = readJson(folder, 'manifest.json');
            if (!file) return [`${folder}: no listing in the manifest`];
            const raw = readJson(folder, file);
            const listing = readListing(raw, `http://localhost/scripts/extensions/${folder}/${file}`);
            const missing = ['description', 'icon', 'about', 'tags', 'steps', 'notes'].filter(x => !listing[x].length);
            const unanswered = TOUCHES_QUESTIONS.filter(x => !listing.touches?.answers[x]);
            return [
                ...missing.map(x => `${folder}: no ${x}`),
                ...unanswered.map(x => `${folder}: "${x}" is not answered`),
                ...listing.tags.filter(x => !DEFAULT_TAGS[x]).map(x => `${folder}: unknown tag ${x}`),
                // Longer texts and lists are cut when they are read
                ...['about', 'steps', 'notes'].filter(x => JSON.stringify(listing[x]) !== JSON.stringify(raw[x])).map(x => `${folder}: ${x} is too long`),
            ];
        });
        expect(builtIns.length).toBeGreaterThan(0);
        expect(problems).toEqual([]);
    });
});
