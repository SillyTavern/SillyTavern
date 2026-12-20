/**
 * Puts the extensions on this server and the ones on a list into one inventory, and finds and sorts them.
 *
 * No imports from the app on purpose: this module is unit tested in Node.js.
 */
import { getRepositoryKey, getRepositoryOwner, getRepositoryPage } from './catalog.js';

/** @typedef {import('./catalog.js').Listing} Listing */
/** @typedef {import('./catalog.js').LibraryTag} LibraryTag */
/** @typedef {import('./catalog.js').Signals} Signals */
/** @typedef {import('../extensions.js').ExtensionState} ExtensionState */

/**
 * @typedef {Listing & {
 *   id: string,
 *   origin: 'core'|'official'|'third',
 *   url: string,
 *   owner: string,
 *   listed: boolean,
 *   installed: ExtensionState|null,
 *   conflict: ExtensionState|null,
 *   signals: Signals,
 * }} LibraryItem
 * An extension in the library.
 * `origin` always comes from this server or the repository address, never from what a list says.
 * `conflict` is an extension from another address that already uses the folder this one would be installed into.
 */

/** @typedef {'all'|'core'|'official'|'third'|'installed'|'saved'} Scope */
/** @typedef {'stars'|'trend'|'changed'|'release'|'name'|'loading'} Order */

const byName = (a, b) => a.name.localeCompare(b.name);
const getLoadingOrder = item => parseInt(item.installed?.manifest.loading_order) || 0;
const byLoadingOrder = (a, b) => getLoadingOrder(a) - getLoadingOrder(b) || byName(a, b);
const thirdPartyPrefix = 'third-party/';
const usesFolderOf = (entry, state) => state.name.slice(thirdPartyPrefix.length).toLowerCase() === entry.folder.toLowerCase();

/**
 * @param {ExtensionState} state
 * @returns {Partial<Listing>} What the manifest already says
 */
function fromManifest({ name, manifest }) {
    return { name: String(manifest.display_name || name.replace(thirdPartyPrefix, '')), description: String(manifest.description ?? '') };
}

/**
 * Fills everything the first listing leaves open from the second one.
 * @param {Partial<Listing>} listing
 * @param {Partial<Listing>} other
 * @returns {Partial<Listing>}
 */
function fill(listing, other) {
    const isOpen = value => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
    const filled = { ...other, ...Object.fromEntries(Object.entries(listing).filter(([, value]) => !isOpen(value))) };
    // This one only describes the picture, so it comes from the same place
    filled.coverContain = (listing.cover ? listing : other).coverContain ?? false;
    return filled;
}

/**
 * Finds out which extensions of a list are installed. The same address counts first, then one from before
 * the repository moved. A copy that does not know where it came from is recognized by its folder.
 * @param {import('./catalog.js').ListEntry[]} entries
 * @param {ExtensionState[]} external
 * @returns {Map<import('./catalog.js').ListEntry, ExtensionState>}
 */
function matchInstalled(entries, external) {
    /** @type {((entry: import('./catalog.js').ListEntry, state: ExtensionState) => boolean)[]} */
    const rules = [
        (entry, { url }) => getRepositoryKey(url) === entry.key,
        (entry, { url }) => entry.formerKeys.includes(getRepositoryKey(url)),
        (entry, state) => !state.url && usesFolderOf(entry, state),
    ];
    const matches = new Map();
    const free = new Set(external);
    for (const fits of rules) {
        for (const entry of entries) {
            const state = matches.has(entry) ? null : [...free].find(x => fits(entry, x));
            if (!state) continue;
            matches.set(entry, state);
            free.delete(state);
        }
    }
    return matches;
}

/**
 * @param {Listing|undefined} listing What an extension says about itself
 * @returns {Listing|undefined} The answers in there can only be from its author
 */
function withAuthor(listing) {
    return listing?.touches ? { ...listing, touches: { ...listing.touches, statedBy: 'author' } } : listing;
}

/**
 * @param {object} data
 * @param {ExtensionState[]} data.states Extensions on this server
 * @param {Record<string, Listing>} data.listings Their own listings, by internal name
 * @param {import('./catalog.js').ListEntry[]} data.entries Extensions on the list
 * @param {Record<string, Signals>} data.signals By repository key
 * @param {(url: string) => boolean} data.isOfficial Whether an address belongs to the SillyTavern organization
 * @returns {LibraryItem[]}
 */
export function buildInventory({ states, listings, entries, signals, isOfficial }) {
    const empty = { tags: [], keywords: [], steps: [], notes: [], commands: [], images: [], icon: '', cover: '', coverContain: false, about: '', docs: '', touches: null, description: '' };
    const external = states.filter(x => x.type !== 'system');
    const matches = matchInstalled(entries, external);
    const matched = new Set(matches.values());

    const listed = entries.map(entry => {
        const installed = matches.get(entry) ?? null;
        const own = installed ? withAuthor(listings[installed.name]) : null;
        // A list may claim any former address, so an installed copy is judged by the one it really has
        const page = getRepositoryPage(installed?.url);
        const url = !page || getRepositoryKey(page) === entry.key ? entry.url : page;
        return {
            ...empty, ...(own ? fill(entry, own) : entry),
            // Nobody knows this better than the author of the version that is installed
            touches: own?.touches ?? entry.touches,
            id: entry.key,
            origin: isOfficial(url) ? 'official' : 'third',
            url, owner: getRepositoryOwner(url),
            listed: true, installed,
            conflict: installed ? null : external.find(x => usesFolderOf(entry, x)) ?? null,
            signals: signals[entry.key] ?? {},
        };
    });

    const local = states.filter(x => !matched.has(x)).map(state => {
        const isCore = state.type === 'system';
        const url = getRepositoryPage(state.url);
        return {
            ...empty, ...fill(withAuthor(listings[state.name]) ?? {}, fromManifest(state)),
            id: state.name,
            origin: isCore ? 'core' : isOfficial(state.url) ? 'official' : 'third',
            url,
            owner: url ? getRepositoryOwner(url) : String(state.manifest.author ?? ''),
            listed: false, installed: state, conflict: null,
            signals: signals[getRepositoryKey(url)] ?? {},
        };
    });

    return /** @type {LibraryItem[]} */ ([...listed, ...local]);
}

/**
 * How well an extension fits what somebody typed. Every word has to fit somewhere.
 * @param {LibraryItem} item
 * @param {string[]} words In lower case
 * @param {Record<string, LibraryTag>} tags
 * @returns {number} 0 if it does not fit
 */
function getScore(item, words, tags) {
    const name = item.name.toLowerCase();
    const description = item.description.toLowerCase();
    const commands = item.commands.map(x => x.toLowerCase());
    const extra = [
        item.owner, ...item.keywords, ...commands,
        ...item.tags.flatMap(key => tags[key] ? [tags[key].name, tags[key].description, ...tags[key].words] : [key]),
    ].join(' ').toLowerCase();

    let total = 0;
    for (const word of words) {
        let points = 0;
        if (word.startsWith('/')) points = commands.some(x => x.startsWith(word)) ? 8 : 0;
        else if (name.startsWith(word)) points = 10;
        else if (name.includes(word)) points = 7;
        else if (extra.includes(word)) points = 3;
        else if (description.includes(word)) points = 2;
        if (!points) return 0;
        total += points;
    }
    return total;
}

/** @type {Partial<Record<Order, (item: LibraryItem) => number|undefined>>} */
const ORDER_VALUES = {
    stars: x => x.signals.stars,
    trend: x => x.signals.trend,
    changed: x => x.signals.changed ? Date.parse(x.signals.changed) : undefined,
    release: x => x.signals.release ? Date.parse(x.signals.release.date) : undefined,
};

/**
 * @param {LibraryItem[]} items
 * @param {object} [options]
 * @param {boolean} [options.hasLoadingOrder] Whether all of them are on this server
 * @returns {Order[]} The orders there is data for
 */
export function getPossibleOrders(items, { hasLoadingOrder = false } = {}) {
    const withData = /** @type {Order[]} */ (Object.keys(ORDER_VALUES)).filter(x => items.some(item => ORDER_VALUES[x](item) !== undefined));
    return [...withData, 'name', ...hasLoadingOrder ? [('loading')] : []];
}

/**
 * @param {LibraryItem} item
 * @param {Scope} scope
 * @param {Set<string>} saved Ids of saved extensions
 * @returns {boolean}
 */
export function isInScope(item, scope, saved) {
    // A built-in one only belongs there if it needs attention
    if (scope === 'installed') return Boolean(item.installed) && (item.origin !== 'core' || Boolean(item.installed.error));
    if (scope === 'saved') return saved.has(item.id);
    return scope === 'all' || item.origin === scope;
}

/**
 * @typedef {object} ItemGroup
 * @property {'found'|'failed'|'updates'|'ranked'|'unranked'|'core'|'named'} kind
 * @property {LibraryItem[]} items
 */

/**
 * Finds and sorts extensions.
 * @param {LibraryItem[]} items
 * @param {object} filter
 * @param {string} filter.query
 * @param {Scope} filter.scope
 * @param {Set<string>} filter.chosenTags All of them have to fit
 * @param {Set<string>} filter.saved
 * @param {Order} filter.order
 * @param {(item: LibraryItem) => boolean} [filter.hasUpdate] Among the installed ones, those that failed to load come first, then those with an update
 * @param {Record<string, LibraryTag>} tags
 * @returns {ItemGroup[]} Groups in the order to show them. None of them is empty
 */
export function findItems(items, { query, scope, chosenTags, saved, order, hasUpdate = () => false }, tags) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const list = items.filter(x => isInScope(x, scope, saved) && [...chosenTags].every(tag => x.tags.includes(tag)));

    if (words.length) {
        const found = list.map(item => ({ item, score: getScore(item, words, tags) })).filter(x => x.score)
            .sort((a, b) => b.score - a.score || (b.item.signals.stars ?? 0) - (a.item.signals.stars ?? 0) || byName(a.item, b.item));
        return found.length ? [{ kind: 'found', items: found.map(x => x.item) }] : [];
    }

    if (scope === 'installed') {
        const failed = list.filter(x => x.installed.error).sort(byName);
        const updates = list.filter(x => !failed.includes(x) && hasUpdate(x)).sort(byName);
        const rest = list.filter(x => !failed.includes(x) && !updates.includes(x));
        /** @type {ItemGroup[]} */
        const groups = [{ kind: 'failed', items: failed }, { kind: 'updates', items: updates }, ...findItems(rest, { query, scope: 'all', chosenTags, saved, order }, tags)];
        return groups.filter(x => x.items.length);
    }

    const value = ORDER_VALUES[order];
    /** @type {ItemGroup[]} */
    const groups = !ORDER_VALUES[order] ? [{ kind: 'named', items: list.sort(order === 'loading' ? byLoadingOrder : byName) }] : [
        { kind: 'ranked', items: list.filter(x => x.origin !== 'core' && value(x) !== undefined).sort((a, b) => value(b) - value(a) || byName(a, b)) },
        { kind: 'unranked', items: list.filter(x => x.origin !== 'core' && value(x) === undefined).sort(byName) },
        { kind: 'core', items: list.filter(x => x.origin === 'core').sort(byName) },
    ];
    return groups.filter(x => x.items.length);
}
