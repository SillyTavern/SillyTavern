import { t, translate } from '../../../i18n.js';
import { button, create, icon, toggle } from './dom.js';
import { SETUP_FIELDS } from './fields.js';
import { formatValue, getFieldLabel } from './format.js';
import { getManualLayer } from './live.js';

/** @typedef {import('./operations.js').StackEntry} StackEntry */

const ENTRY_ICONS = { profile: 'fa-plug', include: 'fa-link', switch: 'fa-toggle-on', overlay: 'fa-layer-group', manual: 'fa-pen' };

/**
 * @param {StackEntry} entry Entry
 * @returns {string} What the entry contributes at the moment
 */
function describeStatus(entry) {
    switch (entry.status) {
        case 'active': return t`Active`;
        case 'partial': return t`${entry.active} of ${entry.total} active`;
        case 'overridden': return t`Overridden`;
        case 'disabled': return t`Off`;
        case 'missing': return t`Missing`;
        case 'incompatible': return t`Does not fit`;
        default: return entry.status;
    }
}

/**
 * @param {Record<string, any>} values Values by field key
 * @returns {string} One line with all values
 */
export function summarizeValues(values) {
    return SETUP_FIELDS.filter(({ key }) => values[key] !== undefined)
        .map(({ key }) => t`${getFieldLabel(key)}: ${formatValue(key, values[key])}`).join(' · ');
}

/**
 * @param {StackEntry} entry Entry
 * @returns {string} Why it, or some of its settings, cannot be used
 */
export function describeIssues({ issues }) {
    return issues.map(({ key, message }) => key ? t`${getFieldLabel(key)}: ${translate(message)}` : translate(message)).join(' ');
}

/**
 * @param {StackEntry} entry Entry
 * @returns {string} Name
 */
export function getEntryName(entry) {
    if (entry.kind === 'manual') return t`Changed by hand`;
    return entry.name || t`Missing profile`;
}

/**
 * Switches, included profiles, own settings and overlays of a profile.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
export function renderStack(manager, profile) {
    const { operations } = manager;
    const isSelected = operations.getSelectedId() === profile.id;
    const stack = operations.resolve(profile.id, isSelected && manager.live ? getManualLayer(profile, manager.live) : undefined);
    const root = stack.entries.find(entry => entry.kind === 'profile');
    const switches = root?.children.filter(entry => entry.kind === 'switch') ?? [];
    const included = root?.children.filter(entry => entry.kind === 'include') ?? [];
    const overlays = stack.entries.filter(entry => entry.kind === 'overlay');

    return [
        renderSectionTitle(t`Quick switches`, operations.saveSwitch && isSelected && button({ key: 'new-switch', icon: 'fa-plus', text: t`New switch`, class: 'cpm-link-button', onClick: () => manager.editSwitch(profile.id) })),
        switches.length
            ? create('div', { class: 'cpm-card' }, switches.map((entry, index) => renderSwitch(manager, entry, isSelected, index === 0)))
            : create('p', { class: 'cpm-empty', text: t`A switch turns a few settings on and off together. Change something in the live setup, then make it a switch.` }),

        renderSectionTitle(t`Included profiles`, operations.include && button({ key: 'include', icon: 'fa-link', text: t`Include profile`, class: 'cpm-link-button', onClick: () => manager.chooseProfile('include') })),
        included.length
            ? create('div', { class: 'cpm-card' }, included.map((entry, index) => renderTree(manager, entry, 0, index === 0)))
            : create('p', { class: 'cpm-empty', text: t`An included profile is loaded together with this one, and later changes to it arrive here too.` }),

        root && create('div', { class: 'cpm-card' }, [create('div', { class: 'cpm-entry' }, [
            icon('fa-pen', 'cpm-entry-icon'),
            create('div', { class: 'cpm-row-text' }, [create('span', { class: 'cpm-row-name', text: t`Own settings` }), create('small', { text: summarizeValues(root.values) || t`None` })]),
            renderStatus(root),
        ])]),
        create('p', { class: 'cpm-hint', text: t`Included profiles load first, in this order. The settings of this profile come next, then the switches that are on.` }),

        ...(isSelected ? [
            renderSectionTitle(t`Temporary overlays`, operations.addOverlay && button({ key: 'overlay', icon: 'fa-plus', text: t`Add overlay`, class: 'cpm-link-button', onClick: () => manager.chooseProfile('overlay') })),
            overlays.length
                ? create('div', { class: 'cpm-card' }, overlays.map((entry, index) => renderTree(manager, entry, 0, index === 0)))
                : create('p', { class: 'cpm-empty', text: t`Try a profile on top of this one, without changing it.` }),
        ] : []),
    ];
}

/**
 * @param {string} title Title
 * @param {HTMLElement|false|undefined} action Button on the right
 * @returns {HTMLElement} Heading with an action
 */
function renderSectionTitle(title, action) {
    return create('div', { class: 'cpm-section-head' }, [create('h4', { class: 'cpm-section-title', text: title }), action]);
}

/**
 * @param {StackEntry} entry Entry
 * @returns {HTMLElement} State as text
 */
function renderStatus(entry) {
    return create('span', { class: `cpm-entry-status cpm-entry-${entry.status}`, text: describeStatus(entry), title: describeIssues(entry) || undefined });
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {StackEntry} entry Switch
 * @param {boolean} isLive Whether the switch belongs to the setup in use
 * @param {boolean} isFirst Whether nothing comes before it
 * @returns {HTMLElement} Row
 */
function renderSwitch(manager, entry, isLive, isFirst) {
    const { operations } = manager;
    return create('div', { class: 'cpm-entry' }, [
        icon(ENTRY_ICONS.switch, 'cpm-entry-icon'),
        create('div', { class: 'cpm-row-text' }, [
            create('span', { class: 'cpm-row-name', text: entry.name }),
            create('small', { text: summarizeValues(entry.values) }),
        ]),
        entry.status !== 'disabled' && entry.status !== 'active' && renderStatus(entry),
        isLive && operations.setEnabled
            ? toggle({ key: `switch:${entry.path}`, label: entry.name, checked: entry.status !== 'disabled', disabled: manager.busy, onChange: (on) => manager.run(() => operations.setEnabled(entry.path, on)) })
            : create('small', { text: entry.onByDefault ? t`On when loaded` : t`Off when loaded` }),
        operations.moveEntry && !isFirst && button({ key: `up:${entry.path}`, icon: 'fa-arrow-up', title: t`Move "${entry.name}" earlier. Later switches win.`, class: 'cpm-small', onClick: () => manager.run(() => operations.moveEntry(entry.path, -1)) }),
        operations.saveSwitch && button({ key: `edit:${entry.path}`, icon: 'fa-pencil', title: t`Edit "${entry.name}"`, class: 'cpm-small', onClick: () => manager.editSwitch(entry.profileId, entry) }),
    ]);
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {StackEntry} entry Included profile or overlay
 * @param {number} depth Nesting depth
 * @param {boolean} [isFirst] Whether nothing comes before it
 * @returns {HTMLElement} Row with everything the profile brings along
 */
function renderTree(manager, entry, depth, isFirst = false) {
    const { operations } = manager;
    const children = entry.children.filter(child => child.kind === 'include');
    const isOverlay = entry.kind === 'overlay';
    return create('div', { class: 'cpm-tree' }, [
        create('div', { class: 'cpm-entry' }, [
            icon(ENTRY_ICONS[entry.kind], 'cpm-entry-icon'),
            create('div', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: getEntryName(entry) }),
                create('small', { text: describeIssues(entry) || summarizeValues(entry.values) }),
            ]),
            renderStatus(entry),
            isOverlay && operations.setEnabled && toggle({ key: `overlay:${entry.path}`, label: getEntryName(entry), checked: entry.status !== 'disabled', disabled: manager.busy, onChange: (on) => manager.run(() => operations.setEnabled(entry.path, on)) }),
            entry.status !== 'missing' && button({ key: `open:${entry.path}`, icon: 'fa-arrow-up-right-from-square', title: t`Open "${getEntryName(entry)}"`, class: 'cpm-small', onClick: () => manager.view(entry.profileId) }),
            depth === 0 && !isFirst && operations.moveEntry && button({ key: `up:${entry.path}`, icon: 'fa-arrow-up', title: t`Move "${getEntryName(entry)}" earlier. Later entries win.`, class: 'cpm-small', onClick: () => manager.run(() => operations.moveEntry(entry.path, -1)) }),
            depth === 0 && operations.removeEntry && button({ key: `remove:${entry.path}`, icon: 'fa-xmark', title: t`Remove "${getEntryName(entry)}" from this setup`, class: 'cpm-small', onClick: () => manager.run(() => operations.removeEntry(entry.path)) }),
        ]),
        children.length > 0 && create('div', { class: 'cpm-tree-children' }, children.map(child => renderTree(manager, child, depth + 1))),
    ]);
}
