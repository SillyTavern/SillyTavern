import { extension_settings } from '../../../extensions.js';
import { t, translate } from '../../../i18n.js';
import { button, create, dropdown, icon } from './dom.js';
import { compareSetups, FIELD_GROUPS, findSharedValues, getFieldEffect, getLiveChanges, getProfileFields, SETUP_FIELDS } from './fields.js';
import { formatValue, getFieldLabel } from './format.js';
import { createProfileIcon, getPresentation, getSubtitle } from './library.js';
import { countChanges } from './live.js';
import { renderStack } from './stack.js';

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @returns {Node[]} Content of the profile view
 */
export function renderDetail(manager) {
    const profile = manager.getViewed();
    if (!profile) {
        return [create('div', { class: 'cpm-placeholder' }, [
            icon('fa-layer-group'),
            create('p', { text: t`Choose a profile to see what it does. Looking at one changes nothing.` }),
        ])];
    }

    /** @type {{key: string, label: string, icon: string, render: () => Node[]}[]} */
    const tabs = [
        manager.operations.resolve && { key: 'stack', label: t`Stack`, icon: 'fa-layer-group', render: () => renderStack(manager, profile) },
        { key: 'settings', label: t`Settings`, icon: 'fa-sliders', render: () => renderSettings(manager, profile) },
        { key: 'compare', label: t`Compare`, icon: 'fa-code-compare', render: () => renderCompare(manager, profile) },
        { key: 'usage', label: t`Usage`, icon: 'fa-diagram-project', render: () => renderUsage(manager, profile) },
    ].filter(Boolean);
    const current = tabs.find(tab => tab.key === manager.tab) ?? tabs[0];

    return [
        renderHeader(manager, profile),
        create('div', { class: 'cpm-tabs', role: 'tablist' }, tabs.map(tab => create('button', {
            type: 'button',
            class: 'cpm-tab interactable',
            role: 'tab',
            id: `cpm_tab_${tab.key}`,
            'aria-selected': String(tab === current),
            'aria-controls': 'cpm_tab_content',
            'data-key': `tab:${tab.key}`,
            on: { click: () => manager.showTab(tab.key) },
        }, [icon(tab.icon), create('span', { text: tab.label })]))),
        create('div', { class: 'cpm-tab-content', id: 'cpm_tab_content', role: 'tabpanel', 'aria-labelledby': `cpm_tab_${current.key}`, 'data-scroll': current.key }, current.render()),
    ];
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {HTMLElement} Name, state and actions
 */
function renderHeader(manager, profile) {
    const { operations } = manager;
    const isSelected = operations.getSelectedId() === profile.id;
    const isFavorite = manager.favorites.has(profile.id);
    const changes = isSelected && manager.live ? countChanges(profile, manager.live) : 0;

    return create('header', { class: 'cpm-hero' }, [
        create('div', { class: 'cpm-hero-top' }, [
            createProfileIcon(profile),
            create('div', { class: 'cpm-hero-text' }, [
                create('span', { class: `cpm-chip ${isSelected ? 'cpm-chip-good' : ''}`, text: isSelected ? t`In use` : t`Preview` }),
                create('h3', { class: 'cpm-name', text: profile.name }),
                create('p', { class: 'cpm-description', text: profile.description || getSubtitle(profile) }),
            ]),
            create('div', { class: 'cpm-hero-tools' }, [
                button({
                    key: 'favorite', icon: 'fa-star', class: isFavorite ? 'cpm-favorite' : '',
                    title: isFavorite ? t`Remove from favorites` : t`Add to favorites`,
                    attributes: { 'aria-pressed': String(isFavorite) },
                    onClick: () => manager.toggleFavorite(profile.id),
                }),
                isSelected && button({ key: 'edit', icon: 'fa-pencil', title: t`Edit name and included settings`, onClick: () => operations.edit() }),
                isSelected && button({ key: 'delete', icon: 'fa-trash-can', title: t`Delete this profile`, onClick: () => operations.remove() }),
            ]),
        ]),
        create('div', { class: 'cpm-hero-actions' }, [
            !isSelected && button({ key: 'use', icon: 'fa-check', text: getPresentation(profile) === 'overlay' ? t`Apply to current setup` : t`Use profile`, class: 'menu_button_default', disabled: manager.busy, onClick: () => manager.use(profile.id) }),
            isSelected && button({ key: 'save', icon: 'fa-save', text: t`Save current setup`, title: t`Save the current settings into this profile`, disabled: manager.busy, onClick: () => operations.update() }),
            isSelected && button({ key: 'reload', icon: 'fa-recycle', text: t`Load again`, title: t`Set everything back to what this profile has saved`, disabled: manager.busy, onClick: () => manager.use(profile.id) }),
            isSelected && create('small', { class: 'cpm-hint', text: changes ? t`Changed since loading: ${changes}` : t`The current setup matches this profile.` }),
        ]),
    ]);
}

/**
 * Every setting of a profile, including the ones it leaves alone.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
function renderSettings(manager, profile) {
    const isSelected = manager.operations.getSelectedId() === profile.id;
    const changes = new Map(isSelected && manager.live ? getLiveChanges(profile, manager.live.values).map(change => [change.key, change]) : []);
    const fields = getProfileFields(profile);

    return FIELD_GROUPS.flatMap(group => {
        const inGroup = fields.filter(field => field.group === group.key);
        if (!inGroup.length) return [];
        const used = inGroup.filter(({ key }) => getFieldEffect(profile, key) !== 'keep');
        const kept = inGroup.filter(field => !used.includes(field));
        return [
            create('h4', { class: 'cpm-section-title', text: translate(group.label) }),
            used.length > 0 && create('dl', { class: 'cpm-values' }, used.map(({ key, icon: iconName }) => {
                const change = changes.get(key);
                return create('div', { class: 'cpm-value' }, [
                    create('dt', {}, [icon(iconName), create('span', { text: getFieldLabel(key) })]),
                    create('dd', {}, [
                        create('span', { class: 'cpm-value-text', text: getFieldEffect(profile, key) === 'clear' ? t`Clears the setting` : formatValue(key, profile[key]) }),
                        change && create('small', { class: 'cpm-changed', text: t`Now: ${formatValue(key, change.live) || t`Not set`}` }),
                    ]),
                ]);
            })),
            kept.length > 0 && create('p', { class: 'cpm-hint cpm-value-rest', text: t`Keeps what is current: ${kept.map(({ key }) => getFieldLabel(key)).join(', ')}` }),
        ].filter(Boolean);
    });
}

/**
 * Compares the viewed profile with the live setup or with another profile.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
function renderCompare(manager, profile) {
    const others = manager.operations.list().filter(other => other.id !== profile.id);
    const other = others.find(x => x.id === manager.compareId);
    const otherValues = other ? getSavedValues(other) : manager.live?.values ?? {};
    const rows = compareSetups(getSavedValues(profile), otherValues)
        // Profiles do not save these, so there is nothing to compare them with
        .filter(row => !SETUP_FIELDS.find(field => field.key === row.key).generation)
        // A setting the profile leaves alone would stay as it is, so it does not differ from the live setup
        .map(row => other || row.first !== undefined ? row : { ...row, different: false });
    const shown = manager.showEqual ? rows : rows.filter(row => row.different);
    const cell = (key, value) => create('td', value === undefined ? { class: 'cpm-quiet', text: t`Keeps the current setting` } : { text: formatValue(key, value) });

    const showEqual = create('input', { type: 'checkbox', 'data-key': 'show-equal', on: { change: () => manager.setShowEqual(showEqual.checked) } });
    showEqual.checked = manager.showEqual;

    return [
        create('div', { class: 'cpm-compare-options' }, [
            create('label', { for: 'cpm_compare_with', text: t`Compare with` }),
            dropdown({
                key: 'compare-with', id: 'cpm_compare_with', value: other?.id ?? '',
                choices: [{ value: '', label: t`Live setup` }, ...others.map(x => ({ value: x.id, label: x.name }))],
                onChange: (id) => manager.compareWith(id),
            }),
            create('label', { class: 'checkbox_label' }, [showEqual, create('span', { text: t`Show equal settings` })]),
        ]),
        shown.length
            ? create('table', { class: 'cpm-compare' }, [
                create('thead', {}, [create('tr', {}, [
                    create('th', { scope: 'col', text: t`Setting` }),
                    create('th', { scope: 'col', text: profile.name }),
                    create('th', { scope: 'col', text: other?.name ?? t`Live setup` }),
                ])]),
                create('tbody', {}, shown.map(row => create('tr', { class: row.different ? '' : 'cpm-quiet' }, [
                    create('th', { scope: 'row', text: getFieldLabel(row.key) }),
                    cell(row.key, row.first),
                    cell(row.key, row.second),
                ]))),
            ])
            : create('p', { class: 'cpm-empty', text: t`There is no difference.` }),
    ];
}

/**
 * @param {Record<string, any>} profile Connection profile
 * @returns {Record<string, any>} Its settings with an effect, by field key
 */
function getSavedValues(profile) {
    return Object.fromEntries(getProfileFields(profile).filter(({ key }) => getFieldEffect(profile, key) !== 'keep').map(({ key }) => [key, profile[key]]));
}

/**
 * Finds the extensions that saved the id of a profile in their settings.
 * @param {string} profileId Profile id
 * @returns {string[]} Names of their settings
 */
function findExtensionsUsing(profileId) {
    // Searches what would be saved, because the objects in memory can refer to each other
    const id = JSON.stringify(profileId);
    return Object.keys(extension_settings).filter(name => name !== 'connectionManager' && JSON.stringify(extension_settings[name])?.includes(id));
}

/**
 * What depends on a profile, and what it has in common with others.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
function renderUsage(manager, profile) {
    const extensions = findExtensionsUsing(profile.id);
    const shared = findSharedValues(profile, manager.operations.list());
    return [
        create('h4', { class: 'cpm-section-title', text: t`Used by` }),
        extensions.length
            ? create('ul', { class: 'cpm-usage' }, extensions.map(name => create('li', {}, [icon('fa-cubes'), create('span', { text: name })])))
            : create('p', { class: 'cpm-empty', text: t`No extension has selected this profile in its settings.` }),
        create('p', { class: 'cpm-hint', text: t`Quick Replies and scripts can use a profile by its name. They cannot be listed here, so check them before you rename or delete it.` }),
        create('h4', { class: 'cpm-section-title', text: t`In common with other profiles` }),
        shared.length
            ? create('dl', { class: 'cpm-values' }, shared.map(({ key, value, profiles }) => create('div', { class: 'cpm-value' }, [
                create('dt', {}, [create('span', { text: getFieldLabel(key) })]),
                create('dd', {}, [
                    create('span', { class: 'cpm-value-text', text: formatValue(key, value) }),
                    create('span', { class: 'cpm-links' }, profiles.map(other => button({ key: `shared:${key}:${other.id}`, text: other.name, onClick: () => manager.view(other.id) }))),
                ]),
            ])))
            : create('p', { class: 'cpm-empty', text: t`No other profile has the same server, preset or templates.` }),
    ];
}
