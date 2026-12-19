/** Where the list of downloadable extensions comes from, and the copy of it that is kept in this browser. */
import { localforage } from '../../lib.js';
import { saveSettingsDebounced } from '../../script.js';
import { extension_settings } from '../extensions.js';
import { readList, readSignals } from './catalog.js';

const OFFICIAL_LIST_URL = 'https://raw.githubusercontent.com/SillyTavern/SillyTavern-Content/main/extension-library.json';
const DAY = 24 * 60 * 60 * 1000;
const TIMEOUT = 30 * 1000;

const storage = localforage.createInstance({ name: 'SillyTavern_ExtensionLibrary' });

/**
 * @typedef {object} LibrarySettings
 * @property {'official'|'custom'|'none'} source Which list to use
 * @property {string} url Address of the custom list
 * @property {boolean} daily Whether opening the library may refresh a copy that is older than a day
 * @property {boolean} pictures Whether to show pictures from the list
 * @property {string[]} saved Ids of saved extensions
 */

/**
 * @typedef {object} ListCopy
 * @property {string} url
 * @property {number} time When it was downloaded
 * @property {import('./catalog.js').ExtensionList} list
 * @property {Record<string, import('./catalog.js').Signals>} signals By repository key
 */

/** @returns {LibrarySettings} The saved settings. Change them with `updateLibrarySettings` */
export function getLibrarySettings() {
    return { source: 'official', url: '', daily: false, pictures: true, saved: [], ...extension_settings.library };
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
 * @param {{url: string, time: number, list: unknown, signals?: unknown}} stored What was downloaded, unchanged
 * @returns {ListCopy}
 */
function readCopy({ url, time, list, signals }) {
    return { url, time, list: readList(list, url), signals: signals ? readSignals(signals).repositories : {} };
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

/** @param {ListCopy|null} copy */
export function shouldRefresh(copy) {
    return getLibrarySettings().daily && Boolean(getListUrl()) && Date.now() - (copy?.time ?? 0) > DAY;
}

async function downloadJson(url) {
    const response = await fetch(url, { cache: 'no-cache', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT) });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim());
    return await response.json();
}

/**
 * Downloads the chosen list and keeps a copy. If this fails, the copy from before stays as it is.
 * @returns {Promise<ListCopy>}
 */
export async function downloadList() {
    const url = getListUrl();
    const list = await downloadJson(url);
    const signalsUrl = readList(list, url).signals;
    let signals = null;
    if (signalsUrl) {
        try {
            signals = await downloadJson(signalsUrl);
            readSignals(signals);
        } catch (error) {
            // The list is useful without them, so older numbers or none are fine
            console.warn('Extension library: stars and dates could not be downloaded', error);
            signals = (await storage.getItem(url).catch(() => null))?.signals ?? null;
        }
    }
    const stored = { url, time: Date.now(), list, signals };
    await storage.setItem(url, stored).catch(error => console.warn('Extension library: the list could not be stored', error));
    return readCopy(stored);
}
