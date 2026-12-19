/**
 * Reads extension lists and extension listings. Both are files written by other people,
 * so everything is checked here once and the rest of the library can rely on the result.
 *
 * No imports from the app on purpose: this module is unit tested in Node.js.
 */

/**
 * @typedef {object} LibraryTag
 * @property {string} name Text on the tag
 * @property {string} description What the tag means
 * @property {'purpose'|'uses'} group What it is for, or what it adds to or uses from SillyTavern
 * @property {string} color Background color as `#rrggbb`, or an empty string
 * @property {string} color2 Text color as `#rrggbb`, or an empty string
 * @property {string[]} words Other words people search for
 */

/** @typedef {'network'|'cost'|'data'|'tools'|'code'|'plugin'} TouchesQuestion */
/** @typedef {{answer: 'yes'|'no'|'depends', note: string}} Answer */

/**
 * @typedef {object} Touches What an extension does beyond its own settings
 * @property {'author'|'list'|''} statedBy Who wrote the answers
 * @property {string} version For which version they were written
 * @property {Partial<Record<TouchesQuestion, Answer>>} answers A question without an answer is missing
 */

/**
 * @typedef {object} Listing What is known about an extension. Missing texts are empty, missing lists have no entries
 * @property {string} name
 * @property {string} description One sentence
 * @property {string[]} tags Keys of tags
 * @property {string} icon Font Awesome icon, e.g. `fa-music`
 * @property {string} cover Address of the main picture
 * @property {boolean} coverContain Whether the whole picture has to be visible
 * @property {string[]} keywords Other words people search for
 * @property {string} about
 * @property {string[]} steps How to try it
 * @property {string[]} notes Good to know
 * @property {string[]} commands Slash commands, with the slash
 * @property {{src: string, caption: string}[]} images
 * @property {Touches|null} touches
 * @property {string} docs Address of the documentation
 */

/**
 * @typedef {Listing & {key: string, formerKeys: string[], url: string, folder: string, owner: string}} ListEntry
 * `formerKeys` are the repository keys from before it was moved or renamed.
 */

/**
 * @typedef {object} ExtensionList
 * @property {string} name
 * @property {string} updated ISO date, or an empty string
 * @property {Record<string, LibraryTag>} tags
 * @property {ListEntry[]} entries
 * @property {string} signals Address of the file with stars and dates, or an empty string
 */

/**
 * @typedef {object} Signals Public numbers about a repository. A number that is not known is missing, never 0
 * @property {number} [stars]
 * @property {number} [trend] Stars gained in the last 30 days
 * @property {string} [changed] ISO date of the last commit
 * @property {string} [version] Version in the manifest of the default branch
 * @property {{tag: string, date: string}} [release] Latest stable release
 * @property {boolean} [archived]
 */

/** @type {TouchesQuestion[]} */
export const TOUCHES_QUESTIONS = ['network', 'cost', 'data', 'tools', 'code', 'plugin'];

const ANSWERS = ['yes', 'no', 'depends'];

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, limit = 500) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const texts = (value, count = 20, limit = 500) => Array.isArray(value) ? value.map(x => text(x, limit)).filter(Boolean).slice(0, count) : [];
const color = value => /^#[0-9a-f]{6}$/i.test(text(value)) ? text(value).toLowerCase() : '';
const date = value => Number.isNaN(Date.parse(text(value))) ? '' : new Date(text(value)).toISOString();
const number = value => Number.isFinite(value) ? Math.trunc(value) : undefined;

/**
 * @param {unknown} value
 * @returns {string} The address, or an empty string if it is not a web address
 */
function webUrl(value) {
    try {
        const url = new URL(text(value, 2000));
        return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

/**
 * Resolves the address of a file that belongs to a list or listing.
 * Only files on the same server are allowed, so opening a list never contacts anybody else.
 * @param {unknown} value Relative or absolute address
 * @param {string} baseUrl Address of the list or listing
 * @returns {string} The address, or an empty string
 */
function ownFile(value, baseUrl) {
    const path = text(value, 2000);
    if (!path) return '';
    try {
        const base = new URL(baseUrl);
        const url = new URL(path, base);
        return url.origin === base.origin && ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

/**
 * @param {string} url Repository address, as Git knows it
 * @returns {string} Its page, for example `https://github.com/Owner/Repo`, or an empty string
 */
export function getRepositoryPage(url) {
    const address = webUrl(text(url, 2000).replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/]/, 'https://$1/'));
    if (!address) return '';
    const { protocol, host, pathname } = new URL(address);
    const path = pathname.replace(/\/+$/, '').replace(/\.git$/i, '');
    return path ? `${protocol}//${host}${path}` : '';
}

/**
 * Makes addresses of the same repository comparable.
 * @param {string} url Repository address
 * @returns {string} For example `github.com/owner/repo`, or an empty string
 */
export const getRepositoryKey = url => getRepositoryPage(url).replace(/^https?:\/\//, '').toLowerCase();

/**
 * @param {string} url Repository address
 * @returns {string} Whose repository it is
 */
export const getRepositoryOwner = url => new URL(url).pathname.split('/')[1];

/**
 * @param {string} url Repository address
 * @returns {string} Name of the folder the server installs this repository into
 */
function getRepositoryFolder(url) {
    const path = new URL(url).pathname.replace(/\/+$/, '');
    return path.slice(path.lastIndexOf('/') + 1).replace(/\.git$/, '');
}

/**
 * @param {any} raw
 * @returns {Touches|null}
 */
function readTouches(raw) {
    if (!isObject(raw)) return null;
    /** @type {Touches['answers']} */
    const answers = {};
    for (const question of TOUCHES_QUESTIONS) {
        const value = isObject(raw[question]) ? raw[question] : { answer: raw[question] };
        // Anything that is not a clear answer stays unknown
        if (ANSWERS.includes(value.answer)) answers[question] = { answer: value.answer, note: text(value.note) };
    }
    if (!Object.keys(answers).length) return null;
    return { statedBy: ['author', 'list'].includes(raw.stated_by) ? raw.stated_by : '', version: text(raw.version, 50), answers };
}

/**
 * Reads what a list or a `listing.json` says about an extension.
 * @param {any} raw Parsed JSON
 * @param {string} baseUrl Address of the file it came from
 * @returns {Listing}
 */
export function readListing(raw, baseUrl) {
    const value = isObject(raw) ? raw : {};
    const icon = text(value.icon, 50);
    return {
        name: text(value.name, 100),
        description: text(value.description),
        tags: [...new Set(texts(value.tags, 20, 50))],
        icon: /^fa-[a-z0-9-]+$/.test(icon) ? icon : '',
        cover: ownFile(value.cover, baseUrl),
        coverContain: value.cover_fit === 'contain',
        keywords: texts(value.keywords, 20, 50),
        about: text(value.about, 3000),
        steps: texts(value.steps),
        notes: texts(value.notes),
        commands: texts(value.commands, 100, 100).map(x => x.replace(/^\/*/, '/')),
        images: (Array.isArray(value.images) ? value.images : []).filter(isObject)
            .map(x => ({ src: ownFile(x.src, baseUrl), caption: text(x.caption) })).filter(x => x.src).slice(0, 10),
        touches: readTouches(value.touches),
        docs: webUrl(value.docs),
    };
}

/**
 * Joins tags, where later ones win. Extensions can name any tag, also one like `constructor`,
 * so the result has no properties besides its tags.
 * @param {...Record<string, LibraryTag>} tags
 * @returns {Record<string, LibraryTag>}
 */
export function joinTags(...tags) {
    return Object.assign(Object.create(null), ...tags);
}

/**
 * @param {any} raw Tags by key
 * @returns {Record<string, LibraryTag>}
 */
function readTags(raw) {
    const tags = joinTags();
    for (const [key, value] of Object.entries(isObject(raw) ? raw : {})) {
        const name = text(value?.name, 50);
        if (!name) continue;
        tags[key] = {
            name,
            description: text(value.description),
            group: value.group === 'uses' ? 'uses' : 'purpose',
            color: color(value.color),
            color2: color(value.color2),
            words: texts(value.words, 30, 50),
        };
    }
    return tags;
}

/**
 * @param {string} url Address of a list
 * @returns {string} A short name for a list that does not bring one
 */
export function getListName(url) {
    const { host, pathname } = new URL(url);
    const [owner, repository] = pathname.split('/').filter(Boolean);
    return host === 'raw.githubusercontent.com' && repository ? `${owner}/${repository}` : host;
}

/**
 * Reads a list of extensions. Besides the current format this understands the older one:
 * a plain array of assets, where extensions have the type `extension`.
 * @param {any} json Parsed JSON
 * @param {string} url Address of the list
 * @returns {ExtensionList}
 * @throws {Error} If this is not a list of extensions
 */
export function readList(json, url) {
    const source = Array.isArray(json) ? { extensions: json.filter(x => x?.type === 'extension') } : json;
    if (!isObject(source) || !Array.isArray(source.extensions)) {
        throw new Error('Not a valid extension list');
    }

    /** @type {Map<string, ListEntry>} */
    const entries = new Map();
    for (const raw of source.extensions) {
        const repository = webUrl(raw?.url);
        const key = getRepositoryKey(repository);
        if (!key || entries.has(key)) {
            console.warn('Extension library: skipped an entry, its address is missing or was listed before', raw);
            continue;
        }
        const listing = readListing(raw, url);
        // The older format only knows this one thing about what an extension does
        if (raw.tool === true && !listing.tags.includes('function-tools')) listing.tags.push('function-tools');
        const folder = getRepositoryFolder(repository);
        const formerKeys = texts(raw.former_urls, 10, 2000).map(getRepositoryKey).filter(Boolean);
        entries.set(key, { ...listing, name: listing.name || folder, key, formerKeys, url: repository, folder, owner: getRepositoryOwner(repository) });
    }

    return {
        name: text(source.name, 100) || getListName(url),
        updated: date(source.updated),
        tags: readTags(source.tags),
        entries: [...entries.values()],
        signals: ownFile(source.signals, url),
    };
}

/**
 * Reads the file with stars, dates and releases.
 * @param {any} json Parsed JSON
 * @returns {{updated: string, repositories: Record<string, Signals>}} By repository key
 * @throws {Error} If this is not such a file
 */
export function readSignals(json) {
    if (!isObject(json?.repositories)) {
        throw new Error('This file has no repository data');
    }
    /** @type {Record<string, Signals>} */
    const repositories = {};
    for (const [address, value] of Object.entries(json.repositories)) {
        const key = getRepositoryKey(address.includes('://') ? address : `https://${address}`);
        if (!key || !isObject(value)) continue;
        const release = { tag: text(value.release?.tag, 100), date: date(value.release?.date) };
        repositories[key] = {
            stars: number(value.stars),
            trend: number(value.trend),
            changed: date(value.changed) || undefined,
            version: text(value.version, 50) || undefined,
            release: release.tag && release.date ? release : undefined,
            archived: value.archived === true,
        };
    }
    return { updated: date(json.updated), repositories };
}
