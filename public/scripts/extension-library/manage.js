/** What can be done with an installed extension besides updating it: its branch, who can use it, its data, and turning several on or off. */
import { cleanExtension, disableExtension, enableExtension, getExtensionBranches, getExtensionFolder, hasExtensionHook, isAutoUpdated, isAutoUpdateEnabled, modules, moveExtension, switchExtensionBranch } from '../extensions.js';
import { t } from '../i18n.js';
import { Popup } from '../popup.js';
import { isAdmin } from '../user.js';
import { escapeHtml } from '../utils.js';
import { button, createSwitch, h } from './dom.js';
import { section } from './page.js';
import { getLibrarySettings, updateLibrarySettings } from './source.js';
import { canManage, getUpdateInfo, readBranch, setAutoUpdated } from './updates.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */

/** The leading slash keeps similar folder names apart. @param {LibraryItem} item */
const getFolder = item => `/${getExtensionFolder(item.installed.name)}`;

/**
 * @param {LibraryItem} item
 * @param {() => Promise<void>} onChanged Runs after the files of the extension changed
 * @returns {HTMLElement|null}
 */
export function createInstallation(item, onChanged) {
    const { installed } = item;
    if (!installed || installed.type === 'system') return null;
    const { manifest, type, active } = installed;
    const { status, branch, commit } = getUpdateInfo(item) ?? {};
    const isRepository = status !== 'unsupported';
    const missing = active && Array.isArray(manifest.optional) ? manifest.optional.filter(x => !modules.includes(x)) : [];
    const details = [
        manifest.version ? [t`Version`, manifest.version] : null,
        [t`Folder`, getExtensionFolder(installed.name)],
        [t`Branch`, isRepository ? branch && commit ? `${branch} (${commit})` : branch : t`Not a Git repository`,
            isRepository && canManage(item) ? button(t`Switch branch`, event => chooseBranch(event.currentTarget, item, onChanged)) : null],
        isAutoUpdateEnabled && isRepository && canManage(item) ? [t`Update with SillyTavern`, null,
            createSwitch(isAutoUpdated(installed.name), t`Update with SillyTavern`, enabled => setAutoUpdated(item, enabled), { title: t`Automatically update this extension after a SillyTavern update` })] : null,
        [t`Available to`, type === 'global' ? t`All users` : t`Only you`, isAdmin() ? button(t`Change`, () => move(item, onChanged)) : null],
        missing.length ? [t`Optional modules`, missing.join(', ')] : null,
        hasExtensionHook(installed.name, 'clean') ? [t`Data`, null, button(t`Clean extension data`, () => clean(item))] : null,
    ].filter(x => x && (x[1] || x[2]));
    return section(t`Installation`, h('dl', { class: 'extlib-details' }, details.map(([label, value, control]) => h('div', {}, h('dt', {}, label), h('dd', {}, value ? h('span', {}, value) : null, control)))));
}

/** Shows the branches in place of the button. */
async function chooseBranch(opener, item, onChanged) {
    const place = opener.parentElement;
    const content = [...place.childNodes];
    const isGlobal = item.installed.type === 'global';
    const close = () => {
        place.replaceChildren(...content);
        opener.focus();
    };
    const waiting = button(t`Loading...`, null, { 'aria-disabled': 'true' });
    place.replaceChildren(waiting);
    waiting.focus();
    const branches = await getExtensionBranches(getFolder(item), isGlobal);
    if (!place.isConnected) return;
    if (!branches.length) return close();

    const select = h('select', { class: 'text_pole', 'aria-label': t`Branch` },
        branches.map(x => h('option', { value: x.name, selected: x.current }, `${x.name} (${x.commit}) ${x.label}`)));
    const apply = async event => {
        if (branches.find(x => x.current)?.name === select.value) return close();
        event.currentTarget.disabled = true;
        if (!await switchExtensionBranch(getFolder(item), isGlobal, select.value)) return close();
        await readBranch(item, select.value.replace(/^origin\//, ''));
        place.replaceChildren();
        await onChanged();
    };
    place.replaceChildren(h('div', { class: 'extlib-branches' }, select, h('div', { class: 'extlib-actions' }, button(t`Switch`, apply, { class: 'extlib-primary' }), button(t`Cancel`, close))));
    select.focus();
}

async function move(item, onChanged) {
    const name = escapeHtml(item.name);
    const isGlobal = item.installed.type === 'global';
    const question = isGlobal
        ? t`Are you sure you want to move ${name} to your local extensions? This will make it available only for you.`
        : t`Are you sure you want to move ${name} to the global extensions? This will make it available for all users.`;
    if (!await Popup.show.confirm(t`Move extension`, question)) return;
    if (await moveExtension(getFolder(item), isGlobal ? 'global' : 'local', isGlobal ? 'local' : 'global')) await onChanged();
}

async function clean(item) {
    const confirmed = await Popup.show.confirm(t`Clean extension data`, t`Are you sure you want to clean up data for ${escapeHtml(item.name)}? This action cannot be undone.`);
    if (confirmed) await cleanExtension(getFolder(item));
}

/* Turning several extensions on or off */

const isEnabled = item => item.installed.enabled;

/** @param {LibraryItem[]} items @returns {LibraryItem[]} The ones that were turned off together and are still off */
export const getRestorable = items => items.filter(x => !isEnabled(x) && getLibrarySettings().disabledTogether.includes(x.installed.name));

/**
 * Turns off everything that is on, and remembers it. Some may have been turned on again since the last time, to find a faulty one.
 * @param {LibraryItem[]} items
 */
export async function disableAll(items) {
    const enabled = items.filter(isEnabled);
    updateLibrarySettings({ disabledTogether: [...getRestorable(items), ...enabled].map(x => x.installed.name) });
    for (const { installed } of enabled) await disableExtension(installed.name, false);
}

/** @param {LibraryItem[]} items */
export async function enableAll(items) {
    updateLibrarySettings({ disabledTogether: [] });
    for (const { installed } of items.filter(x => !isEnabled(x))) await enableExtension(installed.name, false);
}
