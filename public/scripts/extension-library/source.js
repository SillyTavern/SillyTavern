/** Where the list of downloadable extensions comes from, and the copy of it that is kept in this browser. */
import { localforage } from '../../lib.js';
import { saveSettingsDebounced } from '../../script.js';
import { extension_settings } from '../extensions.js';
import { readList, readSignals } from './catalog.js';

const OFFICIAL_LIST_URL = 'https://raw.githubusercontent.com/SillyTavern/SillyTavern-Content/main/extension-library.json';
const DAY = 24 * 60 * 60 * 1000;
const TIMEOUT = 30 * 1000;
const MAX_PICTURE_SIZE = 2 * 1024 * 1024;
const MAX_PICTURES_SIZE = 50 * 1024 * 1024;
const PARALLEL_PICTURES = 6;
/** Comes before the address of a list, for the time when it was last asked for */
const ATTEMPT = 'attempt:';

const storage = localforage.createInstance({ name: 'SillyTavern_ExtensionLibrary' });

/**
 * @typedef {object} LibrarySettings
 * @property {'official'|'custom'|'none'} source Which list to use
 * @property {string} url Address of the custom list
 * @property {boolean} daily Whether opening the library may refresh a copy that is older than a day
 * @property {boolean} pictures Whether to show pictures from the list
 * @property {string[]} saved Ids of saved extensions
 * @property {string[]} disabledTogether Internal names of the extensions that were on before all of them were turned off
 */

/**
 * @typedef {object} ListCopy
 * @property {string} url
 * @property {number} time When it was downloaded
 * @property {import('./catalog.js').ExtensionList} list
 * @property {Record<string, import('./catalog.js').Signals>} signals By repository key
 * @property {Record<string, Blob>} pictures By address. They are shown from here, so opening the library contacts nobody
 */

/** @returns {LibrarySettings} The saved settings. Change them with `updateLibrarySettings` */
export function getLibrarySettings() {
    return { source: 'official', url: '', daily: false, pictures: true, saved: [], disabledTogether: [], ...extension_settings.library };
}

/** @param {Partial<LibrarySettings>} changes */
export function updateLibrarySettings(changes) {
    extension_settings.library = { ...getLibrarySettings(), ...changes };
    saveSettingsDebounced();
}

/**
 * @returns {string} Address of the chosen list, or an empty string if there is none.
 * The official list is only ever contacted through this.
 */
export function getListUrl() {
    const { source, url } = getLibrarySettings();
    return { official: OFFICIAL_LIST_URL, custom: url, none: '' }[source] ?? '';
}

/**
 * @param {{url: string, time: number, list: unknown, signals?: unknown, pictures?: Record<string, Blob>}} stored What was downloaded, unchanged
 * @returns {ListCopy}
 */
function readCopy({ url, time, list, signals, pictures }) {
    return { url, time, list: readList(list, url), signals: signals ? readSignals(signals).repositories : {}, pictures: pictures ?? {} };
}

/**
 * Gets the copy of the chosen list from this browser. Does not use the network.
 * @returns {Promise<ListCopy|null>}
 */
export async function getStoredCopy() {
    const url = getListUrl();
    try {
        const stored = url ? await storage.getItem(url) : null;
        return stored ? readCopy(stored) : null;
    } catch (error) {
        console.error('Extension library: the stored list could not be read', error);
        return null;
    }
}

/**
 * @param {ListCopy|null} copy
 * @returns {Promise<boolean>} Whether the daily copy is due. A failed download counts too, so this is never more than once a day
 */
export async function shouldRefresh(copy) {
    const url = getListUrl();
    if (!getLibrarySettings().daily || !url) return false;
    const attempt = await storage.getItem(ATTEMPT + url).catch(() => null);
    return Date.now() - Math.max(copy?.time ?? 0, attempt ?? 0) > DAY;
}

async function download(url) {
    const response = await fetch(url, { cache: 'no-cache', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT) });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim());
    return response;
}

const downloadJson = async url => await (await download(url)).json();

/**
 * Downloads the chosen list and keeps a copy. If this fails, the copy from before stays as it is.
 * @returns {Promise<ListCopy>}
 */
export async function downloadList() {
    const url = getListUrl();
    await storage.setItem(ATTEMPT + url, Date.now()).catch(() => { /* Then the next try may be earlier */ });
    const list = await downloadJson(url);
    const previous = await storage.getItem(url).catch(() => null);
    const signalsUrl = readList(list, url).signals;
    let signals = null;
    if (signalsUrl) {
        try {
            signals = await downloadJson(signalsUrl);
            readSignals(signals);
        } catch (error) {
            // The list is useful without them, so older numbers or none are fine
            console.warn('Extension library: stars and dates could not be downloaded', error);
            signals = previous?.signals ?? null;
        }
    }
    const stored = { url, time: Date.now(), list, signals, pictures: previous?.pictures ?? {} };
    await storage.setItem(url, stored).catch(error => console.warn('Extension library: the list could not be stored', error));
    return readCopy(stored);
}

/**
 * Downloads the pictures of a list, and keeps them with its copy. A picture that fails stays as it was before.
 * @param {ListCopy} copy
 * @returns {Promise<Record<string, Blob>>} By address
 */
export async function downloadPictures({ url, time, list, pictures: known }) {
    const waiting = [...new Set(list.entries.flatMap(x => [x.cover, ...x.images.map(image => image.src)]).filter(Boolean))];
    /** @type {Record<string, Blob>} */
    const pictures = {};
    let size = 0;
    const work = async () => {
        while (waiting.length && size < MAX_PICTURES_SIZE) {
            const src = waiting.shift();
            let picture = known[src];
            try {
                const blob = await (await download(src)).blob();
                if (blob.size > MAX_PICTURE_SIZE) throw new Error('The picture is too large');
                picture = blob;
            } catch (error) {
                console.warn(`Extension library: ${src} could not be downloaded`, error);
            }
            if (!picture) continue;
            pictures[src] = picture;
            size += picture.size;
        }
    };
    await Promise.all(Array.from({ length: PARALLEL_PICTURES }, work));

    try {
        const stored = await storage.getItem(url);
        // There may be a newer copy by now, which brings its own pictures
        if (stored?.time === time) await storage.setItem(url, { ...stored, pictures });
    } catch (error) {
        console.warn('Extension library: the pictures could not be stored', error);
    }
    return pictures;
}
