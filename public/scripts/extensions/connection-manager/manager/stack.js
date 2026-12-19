import { NO_OPTION } from '../../../connection-profiles/composition.js';
import { t, translate } from '../../../i18n.js';
import { canStackOn } from './dialogs.js';
import { button, create, icon, toggle } from './dom.js';
import { getFieldLabel, summarizeValues } from './format.js';
import { getPresentation, PRESENTATION_ICONS } from './library.js';
import { getLoadedSetup, getManualLayer } from './live.js';

/** @typedef {import('./operations.js').StackEntry} StackEntry */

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
 * What can be chosen by hand for an adaptive profile in a stack. An empty id leaves it to the profile.
 * @param {import('./operations.js').StackChoice} choice Choice
 * @returns {{id: string, name: string, isChosen: boolean}[]} Choices
 */
export function getChoiceList({ options, chosenId, chosenBy, offered }) {
    const isOpen = chosenBy === 'fallback';
    return [
        { id: '', name: offered.length > 1 ? t`Decide for each reply` : t`Without a decision`, isChosen: isOpen },
        ...options.map(({ profileId, name }) => ({ id: profileId, name: name || t`Missing profile`, isChosen: !isOpen && chosenId === profileId })),
        ...(!isOpen && chosenId === NO_OPTION ? [{ id: NO_OPTION, name: t`None of them`, isChosen: true }] : []),
    ];
}

/**
 * A profile with everything on top of it. The highest entry is the first one.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
export function renderStack(manager, profile) {
    const { operations } = manager;
    const isSelected = operations.getSelectedId() === profile.id;
    const manual = isSelected && manager.live ? getManualLayer(getLoadedSetup(operations), manager.live) : undefined;
    const { entries } = operations.resolve(profile.id, manual);
    const root = entries.find(entry => entry.kind === 'profile');
    const changes = entries.find(entry => entry.kind === 'manual');
    const connection = root.children.find(entry => entry.kind === 'connection');
    const stacked = root.children.filter(entry => entry.kind === 'stacked');
    const forNow = entries.filter(entry => entry.kind === 'stacked');
    const renderAll = (list, isForNow) => list.map((entry, index) => renderStacked(manager, entry, { isSelected, isForNow, isHighest: index === list.length - 1 })).reverse();

    return [
        create('div', { class: 'cpm-section-head' }, [
            create('h4', { class: 'cpm-section-title', text: t`Stack` }),
            (operations.stack || (isSelected && operations.stackForNow)) && button({ key: 'stack', icon: 'fa-plus', text: t`Put a profile on top`, class: 'cpm-link-button', disabled: manager.busy, onClick: () => manager.addToStack(profile) }),
        ]),
        create('div', { class: 'cpm-card cpm-stack' }, [
            changes && renderRow(changes, { iconName: 'fa-pen', about: summarizeValues(changes.values), controls: [renderStatus(changes)] }),
            ...renderAll(forNow, true),
            ...renderAll(stacked, false),
            renderRow(root, { iconName: PRESENTATION_ICONS[getPresentation(profile)], name: t`Own settings`, about: describeIssues(root) || summarizeValues(root.values) || t`None`, controls: [renderStatus(root)] }),
            connection && renderConnection(manager, profile, connection),
        ]),
        create('p', { class: 'cpm-hint', text: stacked.length + forNow.length
            ? t`The highest one wins. Each one changes only the settings it has.`
            : t`Put a partial profile on top to change only a few settings, such as the temperature. This profile stays as it is.` }),
        !connection && operations.setConnection && getPresentation(profile) === 'completion' && button({ key: 'share-connection', icon: 'fa-link', text: t`Use the connection of another profile`, class: 'cpm-link-button', disabled: manager.busy, onClick: () => manager.chooseConnection(profile) }),
    ].filter(Boolean);
}

/**
 * Ways to put a profile on top of the selected one.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Partial profile, or an adaptive one that chooses between them
 * @returns {HTMLElement[]} Buttons. None if this version cannot do it, or if it does not fit.
 */
export function renderStackActions(manager, profile) {
    const { operations } = manager;
    const selected = manager.getSelected();
    if (!selected || !canStackOn(operations.list(), selected.id, profile)) return [];
    return [
        operations.stackForNow && button({ key: 'stack-now', icon: 'fa-layer-group', text: t`Use on top for now`, title: t`Put it on top of "${selected.name}" without saving that`, class: 'menu_button_default', disabled: manager.busy, onClick: () => manager.putOnTop(selected, profile.id, true) }),
        operations.stack && button({ key: 'stack-save', icon: 'fa-plus', text: t`Add to "${selected.name}"`, title: t`Save it in the stack of "${selected.name}"`, disabled: manager.busy, onClick: () => manager.putOnTop(selected, profile.id, false) }),
    ].filter(Boolean);
}

/**
 * @param {StackEntry} entry Entry
 * @returns {HTMLElement} State as text
 */
function renderStatus(entry) {
    return create('span', { class: `cpm-entry-status cpm-entry-${entry.status}`, text: describeStatus(entry), title: describeIssues(entry) || undefined });
}

/**
 * @param {StackEntry} entry Entry
 * @param {object} options Options
 * @param {string} options.iconName Icon
 * @param {string} [options.name] Name, if it is not the one of the entry
 * @param {string} options.about Second line
 * @param {string|false} [options.note] Third line
 * @param {(Node|false|undefined)[]} options.controls State and buttons
 * @returns {HTMLElement} Row
 */
function renderRow(entry, { iconName, name = getEntryName(entry), about, note, controls }) {
    return create('div', { class: 'cpm-entry', 'data-path': entry.path }, [
        icon(iconName, 'cpm-entry-icon'),
        create('div', { class: 'cpm-row-text' }, [
            create('span', { class: 'cpm-row-name', text: name }),
            about && create('small', { text: about }),
            note && create('small', { class: 'cpm-quiet', text: note }),
        ]),
        create('div', { class: 'cpm-entry-controls' }, controls),
    ]);
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {StackEntry} entry Entry that stands for a profile
 * @returns {HTMLElement|false} Button that shows the profile
 */
function renderOpen(manager, entry) {
    return entry.status !== 'missing' && button({ key: `open:${entry.path}`, icon: 'fa-arrow-up-right-from-square', title: t`Open "${getEntryName(entry)}"`, class: 'cpm-small', onClick: () => manager.view(entry.profileId) });
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @param {StackEntry} entry Profile whose connection is used
 * @returns {HTMLElement} Row
 */
function renderConnection(manager, profile, entry) {
    const { operations } = manager;
    return renderRow(entry, {
        iconName: 'fa-link',
        name: t`Connection of "${getEntryName(entry)}"`,
        about: describeIssues(entry) || summarizeValues(entry.values),
        controls: [
            renderStatus(entry),
            renderOpen(manager, entry),
            operations.setConnection && button({ key: 'unshare-connection', icon: 'fa-link-slash', title: t`Give this profile its own copy of the connection`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.run(() => operations.setConnection(profile.id, '')) }),
        ],
    });
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {StackEntry} entry Stacked profile
 * @param {object} place Place in the stack
 * @param {boolean} place.isSelected Whether it belongs to the setup in use
 * @param {boolean} [place.isForNow] Whether it is not saved in the stack
 * @param {boolean} [place.isHighest] Whether there is nothing it can be moved above
 * @param {boolean} [place.isNested] Whether another stacked profile brought it along
 * @returns {HTMLElement} Row with everything the profile brings along
 */
function renderStacked(manager, entry, { isSelected, isForNow = false, isHighest = true, isNested = false }) {
    const { operations } = manager;
    const { path, choice } = entry;
    const name = getEntryName(entry);
    const isOn = entry.status !== 'disabled';
    const canToggle = isSelected && operations.setEnabled;
    const profile = operations.list().find(x => x.id === entry.profileId);
    const children = entry.children.filter(child => child.kind === 'stacked').reverse();
    const saveTitle = isOn ? t`Save that "${name}" is on when the profile is loaded` : t`Save that "${name}" is off when the profile is loaded`;

    return create('div', { class: 'cpm-tree' }, [
        renderRow(entry, {
            iconName: profile ? PRESENTATION_ICONS[getPresentation(profile)] : 'fa-circle-question',
            about: describeIssues(entry) || (choice ? choice.instruction : summarizeValues(entry.values)),
            note: isForNow && t`Only for now`,
            controls: [
                (isOn || !canToggle) && !(choice && entry.status === 'active') && renderStatus(entry),
                canToggle && toggle({ key: `toggle:${path}`, label: name, checked: isOn, disabled: manager.busy, onChange: (on) => manager.run(() => operations.setEnabled(path, on)) }),
                isSelected && !isForNow && !isNested && operations.saveEnabled && isOn !== entry.onByDefault && button({ key: `save:${path}`, icon: 'fa-save', title: saveTitle, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.run(() => operations.saveEnabled(path, isOn)) }),
                isForNow && operations.keepEntry && button({ key: `keep:${path}`, icon: 'fa-save', title: t`Keep "${name}" in the saved stack`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.run(() => operations.keepEntry(path)) }),
                !isNested && !isHighest && operations.moveEntry && button({ key: `up:${path}`, icon: 'fa-arrow-up', title: t`Move "${name}" higher`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.run(() => operations.moveEntry(path, 1)) }),
                renderOpen(manager, entry),
                !isNested && operations.removeEntry && button({ key: `remove:${path}`, icon: 'fa-xmark', title: t`Take "${name}" out of the stack`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.run(() => operations.removeEntry(path)) }),
            ],
        }),
        choice && renderChoice(manager, entry, isSelected && Boolean(operations.setChoice)),
        children.length > 0 && create('div', { class: 'cpm-tree-children' }, children.map(child => renderStacked(manager, child, { isSelected, isNested: true }))),
    ]);
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {StackEntry} entry Adaptive profile
 * @param {boolean} canChoose Whether the choice can be changed here
 * @returns {HTMLElement} The candidates
 */
function renderChoice(manager, { path, name, status, choice, children }, canChoose) {
    const { operations } = manager;
    const choices = getChoiceList(choice).filter(({ id }) => id || canChoose);
    return create('div', { class: 'cpm-tree-children', role: canChoose ? 'radiogroup' : undefined, 'aria-label': name }, choices.map(({ id, name: label, isChosen }) => {
        const option = choice.options.find(x => x.profileId === id);
        const child = children.find(x => x.profileId === id);
        const radio = canChoose && create('input', {
            type: 'radio', name: path, 'data-key': `choose:${path}:${id}`, disabled: manager.busy || status === 'disabled',
            on: { change: () => manager.run(() => operations.setChoice(path, id)) },
        });
        if (radio) radio.checked = isChosen;
        const isFallback = choice.chosenBy === 'fallback' && id !== '' && choice.chosenId === id;
        return create('div', { class: 'cpm-entry' }, [
            create('label', { class: 'cpm-option' }, [
                radio,
                create('span', { class: 'cpm-row-text' }, [
                    create('span', { class: 'cpm-row-name', text: label }),
                    option?.description && create('small', { text: t`When: ${option.description}` }),
                    child && create('small', { class: 'cpm-quiet', text: describeIssues(child) || summarizeValues(child.values) }),
                ]),
            ]),
            create('div', { class: 'cpm-entry-controls' }, [
                isFallback && create('small', { text: t`Without a decision` }),
                child && !['active', 'disabled'].includes(child.status) && renderStatus(child),
                option?.isUsable && button({ key: `open:${child.path}`, icon: 'fa-arrow-up-right-from-square', title: t`Open "${label}"`, class: 'cpm-small', onClick: () => manager.view(id) }),
            ]),
        ]);
    }));
}
