/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { getRepositoryKey, joinTags, readList, readListing, readSignals } from '../public/scripts/extension-library/catalog.js';
import { buildInventory, findItems, getPossibleOrders } from '../public/scripts/extension-library/inventory.js';
import { DEFAULT_TAGS } from '../public/scripts/extension-library/tags.js';

const LIST_URL = 'https://lists.example/some/folder/list.json';
const isOfficial = url => /^https:\/\/github\.com\/SillyTavern\//i.test(url);

const state = (name, more = {}) => ({ name, type: name.startsWith('third-party/') ? 'local' : 'system', manifest: { display_name: name }, url: '', enabled: true, active: true, error: '', ...more });
const inventory = (data = {}) => buildInventory({ states: [], listings: {}, entries: [], signals: {}, isOfficial, ...data });
const entriesOf = extensions => readList({ extensions }, LIST_URL).entries;
const find = (items, filter = {}) => findItems(items, { query: '', scope: 'all', chosenTags: new Set(), saved: new Set(), order: 'name', ...filter }, joinTags(DEFAULT_TAGS));
const names = groups => groups.map(group => group.items.map(x => x.name));

beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => { }); });
afterEach(() => { jest.restoreAllMocks(); });

describe('installed extensions', () => {
    const items = inventory({ states: [state('memory'), ...['b', 'a', 'd', 'c'].map(x => state(`third-party/${x}`, { manifest: { display_name: x } }))] });

    test('come with updates first, in the chosen order', () => {
        const groups = find(items, { scope: 'installed', hasUpdate: x => ['d', 'b'].includes(x.name) });
        expect(groups.map(x => x.kind)).toEqual(['updates', 'named']);
        expect(names(groups)).toEqual([['b', 'd'], ['a', 'c']]);
    });

    test('that failed to load come before all others, even a built-in one', () => {
        const all = inventory({ states: [state('memory', { error: 'broken' }), state('regex'), state('third-party/a', { error: 'broken' }), state('third-party/b')] });
        const groups = find(all, { scope: 'installed', hasUpdate: () => true });
        expect(groups.map(x => [x.kind, x.items.map(y => y.name)])).toEqual([['failed', ['memory', 'third-party/a']], ['updates', ['third-party/b']]]);
        expect(names(find(all, { scope: 'core' }))).toEqual([['memory', 'regex']]);
    });

    test('can be sorted in the order they are loaded in', () => {
        const all = inventory({ states: [['a', 20], ['b', '3'], ['c', undefined], ['d', 3]].map(([x, loading_order]) => state(`third-party/${x}`, { manifest: { display_name: x, loading_order } })) });
        expect(names(find(all, { scope: 'installed', order: 'loading' }))).toEqual([['c', 'b', 'd', 'a']]);
        expect(getPossibleOrders(all)).toEqual(['name']);
        expect(getPossibleOrders(all, { hasLoadingOrder: true })).toEqual(['name', 'loading']);
    });

    test('have no group for updates if there are none, or in another scope', () => {
        expect(names(find(items, { scope: 'installed' }))).toEqual([['a', 'b', 'c', 'd']]);
        expect(find(items, { hasUpdate: () => true }).map(x => x.kind)).toEqual(['named']);
    });
});

describe('reading a list', () => {
    test('understands the older plain array and ignores other assets', () => {
        const list = readList([
            { id: 'Dice', type: 'extension', name: 'Dice', description: 'Rolls dice', url: 'https://github.com/SillyTavern/Extension-Dice', tool: true },
            { id: 'rain.mp3', type: 'ambient', url: 'https://lists.example/rain.mp3' },
        ], 'https://raw.githubusercontent.com/someone/suite/main/index.json');
        expect(list.name).toBe('someone/suite');
        expect(list.entries).toHaveLength(1);
        expect(list.entries[0]).toMatchObject({ name: 'Dice', owner: 'SillyTavern', folder: 'Extension-Dice', tags: ['function-tools'], touches: null });
    });

    test.each([[{}], [null], ['text'], [{ extensions: {} }]])('refuses %j', json => {
        expect(() => readList(json, LIST_URL)).toThrow('Not a valid extension list');
    });

    test('skips entries without a web address and repeated ones', () => {
        const entries = entriesOf([
            { name: 'First', url: 'https://github.com/a/Same' },
            { name: 'Second', url: 'https://github.com/A/same.git/' },
            { name: 'Script', url: 'javascript:alert(1)' },
            { name: 'File', url: 'file:///etc/passwd' },
            { name: 'Nothing' }, null, 'text',
        ]);
        expect(entries.map(x => x.name)).toEqual(['First']);
    });

    test('only takes pictures and numbers from the server of the list', () => {
        const list = readList({
            signals: '../signals.json',
            extensions: [
                { url: 'https://github.com/a/own', cover: 'covers/own.webp' },
                { url: 'https://github.com/a/other', cover: 'https://tracker.example/pixel.png', images: [{ src: '//tracker.example/1.png' }, { src: 'data:image/png;base64,AA' }, { src: '1.png', caption: 'One' }] },
            ],
        }, LIST_URL);
        expect(list.signals).toBe('https://lists.example/some/signals.json');
        expect(list.entries[0].cover).toBe('https://lists.example/some/folder/covers/own.webp');
        expect(list.entries[1].cover).toBe('');
        expect(list.entries[1].images).toEqual([{ src: 'https://lists.example/some/folder/1.png', caption: 'One' }]);
        expect(readList({ extensions: [], signals: 'https://tracker.example/s.json' }, LIST_URL).signals).toBe('');
    });

    test('keeps questions without a clear answer unknown', () => {
        const { touches } = readListing({ touches: { stated_by: 'SillyTavern', version: '1.2', network: { answer: 'depends', note: 'Only with a key' }, cost: 'no', data: 'maybe', tools: true } }, LIST_URL);
        expect(touches).toEqual({ statedBy: '', version: '1.2', answers: { network: { answer: 'depends', note: 'Only with a key' }, cost: { answer: 'no', note: '' } } });
        expect(readListing({ touches: { data: 'maybe' } }, LIST_URL).touches).toBeNull();
    });

    test('drops colors and icons that are something else', () => {
        const { tags } = readList({ extensions: [], tags: { a: { name: 'A', color: 'url(https://tracker.example)', color2: '#FFFFFF' }, b: { color: '#000000' } } }, LIST_URL);
        expect(tags).toEqual({ a: { name: 'A', description: '', group: 'purpose', color: '', color2: '#ffffff', words: [] } });
        expect(readListing({ icon: 'fa-music" onclick="x' }, LIST_URL).icon).toBe('');
    });

    test('never turns a missing number into 0', () => {
        const { repositories } = readSignals({ repositories: { 'github.com/A/b': { stars: 3, trend: null, changed: 'soon', version: 2, release: { tag: 'v1' } } } });
        expect(repositories['github.com/a/b']).toEqual({ stars: 3, trend: undefined, changed: undefined, version: undefined, release: undefined, archived: false });
        expect(readSignals({ repositories: { 'github.com/a/b': { version: '1.2.0' } } }).repositories['github.com/a/b'].version).toBe('1.2.0');
        expect(() => readSignals([])).toThrow();
    });

    test.each([
        ['https://github.com/Owner/Repo.git', 'github.com/owner/repo'],
        ['git@github.com:Owner/Repo.git', 'github.com/owner/repo'],
        ['ssh://git@codeberg.org/owner/repo', 'codeberg.org/owner/repo'],
        ['https://github.com/', ''],
        ['not an address', ''],
        [undefined, ''],
    ])('compares %s as "%s"', (url, key) => expect(getRepositoryKey(url)).toBe(key));
});

describe('the inventory', () => {
    test('matches an installed extension with its entry on the list', () => {
        const [item, ...rest] = inventory({
            states: [state('third-party/Repo', { url: 'https://github.com/Owner/Repo.git' })],
            entries: entriesOf([{ name: 'From the list', url: 'https://github.com/owner/Repo' }]),
            signals: { 'github.com/owner/repo': { stars: 5 } },
        });
        expect(rest).toHaveLength(0);
        expect(item).toMatchObject({ name: 'From the list', listed: true, conflict: null, installed: { name: 'third-party/Repo' }, signals: { stars: 5 } });
    });

    test('does not let a list take over another extension with the same folder', () => {
        const items = inventory({
            states: [state('third-party/Repo', { url: 'https://github.com/Me/Repo.git' })],
            entries: entriesOf([{ name: 'Same folder', url: 'https://github.com/stranger/Repo' }]),
        });
        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({ name: 'Same folder', installed: null, conflict: { name: 'third-party/Repo' } });
        expect(items[1]).toMatchObject({ listed: false, owner: 'Me', url: 'https://github.com/Me/Repo', installed: { name: 'third-party/Repo' } });
    });

    test('takes an installed copy without a known address as the same extension', () => {
        const [item] = inventory({ states: [state('third-party/Repo')], entries: entriesOf([{ url: 'https://github.com/owner/repo' }]) });
        expect(item.installed.name).toBe('third-party/Repo');
    });

    test('recognizes a copy from before the repository moved', () => {
        const entries = entriesOf([
            { name: 'Moved', url: 'https://github.com/SillyTavern/Moved', former_urls: ['https://github.com/someone/Moved'] },
            { name: 'Renamed', url: 'https://github.com/a/NewName', former_urls: ['https://github.com/a/old_name.git', 7, ''] },
        ]);
        const items = inventory({
            states: [state('third-party/Moved', { url: 'https://github.com/Someone/Moved' }), state('third-party/old_name', { url: 'https://github.com/a/old_name' })],
            entries,
        });
        expect(items).toHaveLength(2);
        expect(items.map(x => [x.name, x.installed.name, x.conflict])).toEqual([['Moved', 'third-party/Moved', null], ['Renamed', 'third-party/old_name', null]]);
        // The copy really comes from there, whatever the list says
        expect(items[0]).toMatchObject({ origin: 'third', owner: 'Someone', url: 'https://github.com/Someone/Moved' });
    });

    test('prefers the exact address over a former one', () => {
        const items = inventory({
            states: [state('third-party/Fork', { url: 'https://github.com/a/Fork' })],
            entries: entriesOf([{ name: 'New', url: 'https://github.com/b/Fork', former_urls: ['https://github.com/a/Fork'] }, { name: 'Old', url: 'https://github.com/a/Fork' }]),
        });
        expect(items.map(x => [x.name, Boolean(x.installed), Boolean(x.conflict)])).toEqual([['New', false, true], ['Old', true, false]]);
    });

    test('decides about the origin itself', () => {
        const items = inventory({
            states: [state('memory')],
            entries: entriesOf([{ id: 'memory', name: 'Summarize', origin: 'core', type: 'system', url: 'https://github.com/stranger/memory' }, { url: 'https://github.com/SillyTavern/Extension-Dice' }]),
        });
        expect(items.map(x => x.origin)).toEqual(['third', 'official', 'core']);
        expect(items[0].installed).toBeNull();
    });

    test('fills what the list leaves open from the listing of the installed extension', () => {
        const [item] = inventory({
            states: [state('third-party/Repo')],
            listings: { 'third-party/Repo': readListing({ name: 'Own name', about: 'Own text', tags: ['games'], cover: 'a.png', cover_fit: 'contain' }, 'http://localhost/scripts/extensions/third-party/Repo/listing.json') },
            entries: entriesOf([{ name: 'List name', description: 'List text', url: 'https://github.com/owner/Repo' }]),
        });
        expect(item).toMatchObject({ name: 'List name', description: 'List text', about: 'Own text', tags: ['games'], coverContain: true });
    });

    test('shows the answers of the author once the extension is installed', () => {
        const touches = { stated_by: 'list', version: '2', data: 'yes' };
        const own = readListing({ touches: { version: '3', data: 'no' } }, 'http://localhost/scripts/extensions/third-party/Repo/listing.json');
        const entries = entriesOf([{ url: 'https://github.com/owner/Repo', touches }]);
        const author = { statedBy: 'author', version: '3', answers: { data: { answer: 'no' } } };
        expect(inventory({ entries })[0].touches).toMatchObject({ statedBy: 'list', version: '2' });
        expect(inventory({ states: [state('third-party/Repo')], entries })[0].touches).toMatchObject({ statedBy: 'list', version: '2' });
        expect(inventory({ states: [state('third-party/Repo')], listings: { 'third-party/Repo': own }, entries })[0].touches).toMatchObject(author);
        expect(inventory({ states: [state('third-party/Repo')], listings: { 'third-party/Repo': own } })[0].touches).toMatchObject(author);
    });

    test('shows an extension without a listing with what its manifest says', () => {
        const [item] = inventory({ states: [state('third-party/Mine', { manifest: { display_name: 'Mine', author: 'Me' } })] });
        expect(item).toMatchObject({ name: 'Mine', owner: 'Me', url: '', tags: [], touches: null });
    });
});

describe('finding extensions', () => {
    const items = inventory({
        states: [state('tts', { manifest: { display_name: 'TTS' } }), state('third-party/Beta', { manifest: { display_name: 'Beta' } })],
        listings: { tts: readListing({ name: 'TTS', description: 'Reads replies aloud', tags: ['audio', 'commands'], commands: ['/speak'], keywords: ['text to speech'] }, LIST_URL) },
        entries: entriesOf([
            { name: 'Alpha', description: 'Keeps notes', tags: ['memory'], url: 'https://github.com/a/alpha' },
            { name: 'Gamma', description: 'Plays music', tags: ['audio', 'scenes'], url: 'https://github.com/a/gamma' },
            { name: 'Delta', description: 'Rolls dice', tags: ['games', 'commands'], url: 'https://github.com/SillyTavern/delta' },
        ]),
        signals: { 'github.com/a/alpha': { stars: 5, release: { tag: 'v1', date: '2026-01-01' } }, 'github.com/a/gamma': { stars: 50 } },
    });

    test('ranks what has numbers and keeps the rest and the built-in ones apart', () => {
        const groups = find(items, { order: 'stars' });
        expect(groups.map(x => x.kind)).toEqual(['ranked', 'unranked', 'core']);
        expect(names(groups)).toEqual([['Gamma', 'Alpha'], ['Beta', 'Delta'], ['TTS']]);
        expect(names(find(items, { order: 'release' }))[0]).toEqual(['Alpha']);
        expect(names(find(items))).toEqual([['Alpha', 'Beta', 'Delta', 'Gamma', 'TTS']]);
    });

    test('only offers orders there is data for', () => {
        expect(getPossibleOrders(items)).toEqual(['stars', 'release', 'name']);
        expect(getPossibleOrders(items.filter(x => !x.listed))).toEqual(['name']);
    });

    test.each([
        ['gamm', ['Gamma']],
        ['lorebook', ['Alpha']],
        ['voice', ['Gamma', 'TTS']],
        ['text to speech', ['TTS']],
        ['/sp', ['TTS']],
        ['/nothing', []],
        ['dice rolls', ['Delta']],
        ['dice music', []],
    ])('finds "%s"', (query, expected) => expect(names(find(items, { query })).flat()).toEqual(expected));

    test('can search with tags nobody described', () => {
        const odd = inventory({ entries: entriesOf([{ name: 'Odd', url: 'https://github.com/a/odd', tags: ['constructor', '__proto__', 'toString'] }]) });
        expect(names(find(odd, { query: 'odd' }))).toEqual([['Odd']]);
        expect(names(find(odd, { query: 'constructor' }))).toEqual([['Odd']]);
        const { tags } = readList(JSON.parse('{"extensions":[],"tags":{"__proto__":{"name":"P"}}}'), LIST_URL);
        expect(Object.keys(joinTags(DEFAULT_TAGS, tags))).toContain('__proto__');
        expect(joinTags(DEFAULT_TAGS, tags).constructor).toBeUndefined();
    });

    test('combines scope, tags and bookmarks', () => {
        expect(names(find(items, { chosenTags: new Set(['audio', 'scenes']) }))).toEqual([['Gamma']]);
        expect(names(find(items, { scope: 'core' }))).toEqual([['TTS']]);
        expect(names(find(items, { scope: 'official' }))).toEqual([['Delta']]);
        expect(names(find(items, { scope: 'installed' }))).toEqual([['Beta']]);
        expect(names(find(items, { scope: 'saved', saved: new Set(['github.com/a/alpha']) }))).toEqual([['Alpha']]);
        expect(find(items, { scope: 'saved' })).toEqual([]);
    });
});
