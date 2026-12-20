/** Updates of installed extensions. The results of a check are kept until the page reloads. */
import { saveSettingsDebounced } from '../../script.js';
import { enqueueVersionCheck, extension_settings, getExtensionFolder, getExtensionVersion, updateExtension } from '../extensions.js';
import { isAdmin } from '../user.js';
import { versionCompare } from '../utils.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */

/**
 * @typedef {object} UpdateInfo
 * @property {'current'|'available'|'updating'|'updated'|'failed'|'unsupported'} status `unsupported` means that it is not a Git repository
 * @property {string} [branch]
 * @property {string} [commit]
 * @property {boolean} [changed] Whether other files are on this server now than the ones that run
 */

/** @typedef {'off'|'notify'|'install'} AutoUpdateMode What happens once a day */

/** @returns {AutoUpdateMode} */
export const getAutoUpdateMode = () => extension_settings.autoUpdate ? 'install' : extension_settings.notifyUpdates ? 'notify' : 'off';

/** @param {AutoUpdateMode} mode */
export function setAutoUpdateMode(mode) {
    Object.assign(extension_settings, { autoUpdate: mode === 'install', notifyUpdates: mode === 'notify' });
    saveSettingsDebounced();
}

/** @param {LibraryItem} item @param {boolean} enabled */
export function setAutoUpdated({ installed }, enabled) {
    extension_settings.autoUpdateChoices[installed.name] = enabled;
    saveSettingsDebounced();
}

/** By internal name. @type {Map<string, UpdateInfo>} */
const updates = new Map();
/** How far the running check is, or null. @type {{done: number, total: number}|null} */
let progress = null;
let checked = false;

/** @param {LibraryItem} item @returns {boolean} Whether this user may change the files of the extension */
export const canManage = ({ installed }) => installed?.type === 'local' || (installed?.type === 'global' && isAdmin());

export const getUpdateProgress = () => progress;
export const wasChecked = () => checked;

/** Whether a new version or another branch only runs after a reload. */
export const isReloadNeeded = () => [...updates.values()].some(x => x.changed);

/** @param {LibraryItem} item @returns {UpdateInfo|undefined} */
export const getUpdateInfo = item => updates.get(item.installed?.name);

/**
 * Before a check, a newer version on the list is a sign for an update too. It needs no request.
 * @param {LibraryItem} item
 * @returns {boolean}
 */
export function hasUpdate(item) {
    if (!canManage(item)) return false;
    const info = getUpdateInfo(item);
    if (info && info.status !== 'failed') return ['available', 'updating'].includes(info.status);
    const [own, listed] = [item.installed.manifest.version, item.signals.version];
    return Boolean(own && listed) && !versionCompare(own, listed);
}

/**
 * Asks the repositories of extensions for new commits. Extensions that were just updated are left out.
 * @param {LibraryItem[]} items
 * @param {() => void} onProgress
 */
export async function checkForUpdates(items, onProgress) {
    if (progress) return;
    const names = items.filter(x => canManage(x) && !['updating', 'updated'].includes(getUpdateInfo(x)?.status)).map(x => x.installed.name);
    progress = { done: 0, total: names.length };
    onProgress();
    await Promise.all(names.map(async name => {
        // The leading slash keeps similar folder names apart
        const version = await enqueueVersionCheck(() => getExtensionVersion(`/${getExtensionFolder(name)}`));
        // It may have been updated in the meantime
        if (!['updating', 'updated'].includes(updates.get(name)?.status)) updates.set(name, { ...readVersion(version), changed: updates.get(name)?.changed });
        progress.done++;
        onProgress();
    }));
    progress = null;
    checked = true;
}

/**
 * Reads the state of an extension after its branch was switched.
 * @param {LibraryItem} item
 * @param {string} branch The chosen one. A branch that is only on this server cannot be checked
 */
export async function readBranch({ installed: { name } }, branch) {
    updates.set(name, { branch, ...readVersion(await getExtensionVersion(`/${getExtensionFolder(name)}`)), changed: true });
}

/** @returns {UpdateInfo} */
function readVersion(version) {
    if (typeof version?.isUpToDate !== 'boolean') return { status: 'failed' };
    const { isUpToDate, currentBranchName: branch, currentCommitHash: commit } = version;
    if (!commit) return { status: 'unsupported' };
    return { status: isUpToDate ? 'current' : 'available', branch, commit: commit.slice(0, 7) };
}

/**
 * Installs updates. The new version runs after the next reload.
 * @param {LibraryItem[]} items
 * @param {() => void} onProgress
 * @returns {Promise<LibraryItem[]>} The extensions that have a new version now
 */
export async function installUpdates(items, onProgress) {
    const waiting = items.filter(x => canManage(x) && getUpdateInfo(x)?.status !== 'updating');
    const before = new Map(waiting.map(x => [x, getUpdateInfo(x)]));
    waiting.forEach(x => updates.set(x.installed.name, { ...before.get(x), status: 'updating' }));
    onProgress();
    const results = await Promise.all(waiting.map(async item => {
        const result = await enqueueVersionCheck(() => updateExtension(`/${getExtensionFolder(item.installed.name)}`));
        const old = before.get(item);
        if (!result) updates.set(item.installed.name, { ...old, status: 'available' });
        else updates.set(item.installed.name, { ...old, commit: result.shortCommitHash, ...result.isUpToDate ? { status: 'current' } : { status: 'updated', changed: true } });
        onProgress();
        return Boolean(result) && !result.isUpToDate;
    }));
    return waiting.filter((_, i) => results[i]);
}
