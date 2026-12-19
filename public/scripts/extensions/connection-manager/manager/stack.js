import { NO_OPTION } from '../../../connection-profiles/composition.js';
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
    const switches = root?.children.filter(entry => entry.kind === 'switch' && !entry.groupPath) ?? [];
    const groups = stack.groups.filter(group => group.isReachable);
    const included = root?.children.filter(entry => entry.kind === 'include') ?? [];
    const overlays = stack.entries.filter(entry => entry.kind === 'overlay');

    return [
        renderSectionTitle(t`Quick switches`, operations.saveSwitch && isSelected && button({ key: 'new-switch', icon: 'fa-plus', text: t`New switch`, class: 'cpm-link-button', onClick: () => manager.editSwitch(profile.id) })),
        switches.length
            ? create('div', { class: 'cpm-card' }, switches.map((entry, index) => renderSwitch(manager, entry, isSelected, index === 0)))
            : create('p', { class: 'cpm-empty', text: t`A switch turns a few settings on and off together. Change something in the live setup, then make it a switch.` }),

        ...(groups.length || operations.saveGroup ? [
            renderSectionTitle(t`Groups`, operations.saveGroup && button({ key: 'new-group', icon: 'fa-plus', text: t`New group`, class: 'cpm-link-button', disabled: manager.busy, onClick: () => manager.editGroup(profile) })),
            ...(groups.length
                ? groups.map(group => renderGroup(manager, profile, group, stack, isSelected))
                : [create('p', { class: 'cpm-empty', text: t`A group keeps only one of its switches or included profiles on. You choose which one, or a decision model does for each reply.` })]),
        ] : []),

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
 * @param {StackEntry[]} entries Entries of a stack
 * @param {string} path Path
 * @returns {StackEntry|undefined} Entry at this place, however deep
 */
function findEntry(entries, path) {
    for (const entry of entries) {
        const found = entry.path === path ? entry : findEntry(entry.children, path);
        if (found) return found;
    }
}

/**
 * What can be chosen in a group by hand. An empty id leaves the choice to the profile.
 * @param {import('./operations.js').StackGroup} group Group
 * @returns {{id: string, name: string, isChosen: boolean}[]} Choices
 */
export function getGroupChoices(group) {
    const isAutomatic = group.byDecision && group.chosenBy === 'default';
    const isChosen = (id) => !isAutomatic && group.chosenId === id;
    return [
        ...(group.byDecision ? [{ id: '', name: t`Decide for each reply`, isChosen: isAutomatic }] : []),
        ...group.options.map(({ id, name }) => ({ id, name: name || t`Missing profile`, isChosen: isChosen(id) })),
        ...(group.isOptional || isChosen(NO_OPTION) ? [{ id: NO_OPTION, name: t`None of them`, isChosen: isChosen(NO_OPTION) }] : []),
    ];
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @param {import('./operations.js').StackGroup} group Group of this profile, or of one that it includes
 * @param {import('./operations.js').ResolvedStack} stack Resolved stack
 * @param {boolean} isLive Whether the group belongs to the setup in use
 * @returns {HTMLElement} Card with the options
 */
function renderGroup(manager, profile, group, stack, isLive) {
    const { operations } = manager;
    const isOwn = group.path === `${profile.id}/${group.id}`;
    const owner = operations.list().find(x => x.id === group.profileId);
    const canChoose = isLive && Boolean(operations.setChoice);
    const about = [
        group.byDecision ? t`A decision model chooses for each reply` : t`You choose`,
        !isOwn && t`Belongs to "${owner?.name}"`,
    ].filter(Boolean).join(' · ');

    return create('div', { class: 'cpm-card cpm-group', role: 'radiogroup', 'aria-label': group.name }, [
        create('div', { class: 'cpm-entry' }, [
            icon(group.byDecision ? 'fa-wand-magic-sparkles' : 'fa-list-check', 'cpm-entry-icon'),
            create('div', { class: 'cpm-row-text' }, [
                create('strong', { class: 'cpm-row-name', text: group.name }),
                create('small', { text: about }),
                group.byDecision && create('small', { class: 'cpm-quiet', text: group.instruction }),
            ]),
            isOwn && operations.saveGroup && button({ key: `edit:${group.path}`, icon: 'fa-pencil', title: t`Edit "${group.name}"`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.editGroup(profile, group.id) }),
            isOwn && operations.removeGroup && button({ key: `delete:${group.path}`, icon: 'fa-trash-can', title: t`Delete the group "${group.name}"`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.removeGroup(profile, group) }),
        ]),
        ...getGroupChoices(group).map(({ id, name, isChosen }) => {
            const option = group.options.find(x => x.id === id);
            const entry = option && findEntry(stack.entries, option.path);
            const radio = canChoose && create('input', { type: 'radio', name: group.path, 'data-key': `choose:${group.path}:${id}`, disabled: manager.busy, on: { change: () => manager.run(() => operations.setChoice(group.path, id)) } });
            if (radio) radio.checked = isChosen;
            const isDefault = group.byDecision && id !== '' && group.chosenBy === 'default' && group.chosenId === id;
            return create('div', { class: 'cpm-entry' }, [
                create('label', { class: 'cpm-option' }, [
                    radio,
                    create('span', { class: 'cpm-row-text' }, [
                        create('span', { class: 'cpm-row-name', text: name }),
                        option?.description && create('small', { text: t`When: ${option.description}` }),
                        entry && create('small', { class: 'cpm-quiet', text: describeIssues(entry) || summarizeValues(entry.values) }),
                    ]),
                ]),
                isDefault && create('small', { text: t`Without a decision` }),
                !canChoose && isChosen && create('small', { text: t`On when loaded` }),
                entry && entry.status !== 'disabled' && entry.status !== 'active' && renderStatus(entry),
                isOwn && entry?.kind === 'switch' && operations.saveSwitch && button({ key: `edit:${entry.path}`, icon: 'fa-pencil', title: t`Edit "${entry.name}"`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.editSwitch(entry.profileId, entry) }),
            ]);
        }),
    ]);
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
