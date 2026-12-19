import { getProfileMode } from '../../../connection-profiles/composition.js';
import { isCompletionProfile } from '../../../connection-profiles/model.js';
import { t, translate } from '../../../i18n.js';
import { findDependents } from './dependents.js';
import { button, create, dropdown, icon } from './dom.js';
import { compareSetups, FIELD_GROUPS, findSharedValues, getField, getFieldEffect, getProfileFields, getSavedValues, SETUP_FIELDS } from './fields.js';
import { formatValue, getFieldLabel } from './format.js';
import { createProfileIcon, getPresentation, getSubtitle } from './library.js';
import { getLoadedSetup, getManualChanges, getManualLayer } from './live.js';
import { isPartlyUsed } from './operations.js';
import { renderDecision, renderRoute } from './special.js';
import { getEntryName, renderStack, renderStackActions } from './stack.js';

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

    const tabs = getTabs(manager, profile);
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
 * @returns {{key: string, label: string, icon: string, render: () => Node[]}[]} Tabs that fit the kind of the profile
 */
function getTabs(manager, profile) {
    const usage = { key: 'usage', label: t`Usage`, icon: 'fa-diagram-project', render: () => renderUsage(manager, profile) };
    switch (getPresentation(profile)) {
        case 'decision': return [{ key: 'decision', label: t`Connection`, icon: 'fa-plug', render: () => renderDecision(manager, profile) }, usage];
        case 'adaptive': return [{ key: 'route', label: t`Choice`, icon: 'fa-wand-magic-sparkles', render: () => renderRoute(manager, profile) }, usage];
        case 'unknown': return [usage];
        default: return [
            hasStack(manager, profile) && { key: 'stack', label: t`Stack`, icon: 'fa-layer-group', render: () => renderStack(manager, profile) },
            { key: 'settings', label: t`Settings`, icon: 'fa-sliders', render: () => renderSettings(manager, profile) },
            { key: 'compare', label: t`Compare`, icon: 'fa-code-compare', render: () => renderCompare(manager, profile) },
            usage,
        ].filter(Boolean);
    }
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Completion profile
 * @returns {boolean} Whether the profile has several parts, or can get them
 */
function hasStack({ operations }, profile) {
    return Boolean(operations.resolve && (operations.stack || profile.stack?.length || profile.connectionProfileId));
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
    const changes = isSelected && manager.live ? getManualChanges(getLoadedSetup(operations), manager.live).length : 0;
    const presentation = getPresentation(profile);
    const isWriter = isCompletionProfile(profile);
    const isSpecial = presentation === 'decision' || presentation === 'adaptive';
    const isPartial = presentation === 'partial';
    const stackActions = isPartial ? renderStackActions(manager, profile) : [];
    const isPinned = operations.routing?.getPinned() === profile.id;
    const couldWriteOnce = !isSelected && operations.routing && presentation === 'completion' && !isPartlyUsed(operations, profile);
    const canWriteOnce = couldWriteOnce && getProfileMode(profile) === 'cc';
    const chip = isSelected ? t`In use` : isWriter ? t`Preview` : getSubtitle(profile);

    return create('header', { class: 'cpm-hero' }, [
        create('div', { class: 'cpm-hero-top' }, [
            createProfileIcon(profile),
            create('div', { class: 'cpm-hero-text' }, [
                create('span', { class: `cpm-chip ${isSelected ? 'cpm-chip-good' : ''}`, text: chip }),
                create('h3', { class: 'cpm-name', text: profile.name }),
                (profile.description || isWriter || isSelected) && create('p', { class: 'cpm-description', text: profile.description || getSubtitle(profile) }),
            ]),
            create('div', { class: 'cpm-hero-tools' }, [
                button({
                    key: 'favorite', icon: 'fa-star', class: isFavorite ? 'cpm-favorite' : '',
                    title: isFavorite ? t`Remove from favorites` : t`Add to favorites`,
                    attributes: { 'aria-pressed': String(isFavorite) },
                    onClick: () => manager.toggleFavorite(profile.id),
                }),
                operations.describe && button({ key: 'describe', icon: 'fa-comment-dots', title: t`Describe when to use this profile`, onClick: () => manager.editDescription(profile) }),
                operations.duplicate && presentation !== 'unknown' && button({ key: 'duplicate', icon: 'fa-copy', title: t`Duplicate this profile`, disabled: manager.busy, onClick: () => manager.duplicate(profile.id) }),
                isSelected && !(isPartial && operations.savePartial) && button({ key: 'edit', icon: 'fa-pencil', title: t`Edit name and included settings`, onClick: () => operations.edit() }),
                isPartial && operations.savePartial && button({ key: 'edit', icon: 'fa-pencil', title: t`Edit this profile`, onClick: () => manager.editPartial(profile) }),
                isSpecial && operations.save && button({ key: 'edit', icon: 'fa-pencil', title: t`Edit this profile`, onClick: () => manager.editSpecial(presentation, profile) }),
                (isSelected || (operations.removeById && (!isWriter || (isPartial && operations.savePartial)))) && button({ key: 'delete', icon: 'fa-trash-can', title: t`Delete this profile`, onClick: () => manager.remove(profile) }),
            ]),
        ]),
        isWriter && create('div', { class: 'cpm-hero-actions' }, [
            ...stackActions,
            !isSelected && !stackActions.length && button({ key: 'use', icon: 'fa-check', text: isPartial ? t`Apply to current setup` : t`Use profile`, class: 'menu_button_default', disabled: manager.busy, onClick: () => manager.use(profile.id) }),
            canWriteOnce && button({
                key: 'pin', icon: 'fa-thumbtack', text: t`Next reply only`, title: t`Let this profile write the next reply, without selecting it`,
                attributes: { 'aria-pressed': String(isPinned) }, disabled: manager.busy, onClick: () => isPinned ? manager.run(async () => operations.routing.pin('')) : manager.pin(profile),
            }),
            isSelected && button({ key: 'save', icon: 'fa-save', text: t`Save current setup`, title: t`Save the current settings into this profile`, disabled: manager.busy, onClick: () => manager.update() }),
            isSelected && button({ key: 'reload', icon: 'fa-recycle', text: t`Load again`, title: t`Set everything back to what this profile has saved`, disabled: manager.busy, onClick: () => manager.restore() }),
            couldWriteOnce && !canWriteOnce && create('small', { class: 'cpm-hint', text: t`Only Chat Completion profiles can write a single reply. To use this one, select it.` }),
            isPartlyUsed(operations, profile) && create('small', { class: 'cpm-hint', text: t`This version only loads the own settings of this profile, not its stack, shared connection and generation settings.` }),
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
    if (profile.stack?.length || profile.connectionProfileId) return renderOrigins(manager, profile);
    const isSelected = manager.operations.getSelectedId() === profile.id;
    const changes = new Map(isSelected && manager.live ? getManualChanges(profile, manager.live).map(change => [change.key, change]) : []);
    const values = getSavedValues(profile);
    const saved = getProfileFields(profile);
    const fields = SETUP_FIELDS.filter(field => saved.includes(field) || Object.hasOwn(values, field.key));

    return FIELD_GROUPS.flatMap(group => {
        const inGroup = fields.filter(field => field.group === group.key);
        if (!inGroup.length) return [];
        const used = inGroup.filter(({ key }) => Object.hasOwn(values, key));
        const kept = inGroup.filter(field => !used.includes(field));
        return [
            create('h4', { class: 'cpm-section-title', text: translate(group.label) }),
            used.length > 0 && create('dl', { class: 'cpm-values' }, used.map(({ key, icon: iconName }) => {
                const change = changes.get(key);
                return create('div', { class: 'cpm-value' }, [
                    create('dt', {}, [icon(iconName), create('span', { text: getFieldLabel(key) })]),
                    create('dd', {}, [
                        create('span', { class: 'cpm-value-text', text: getFieldEffect(values, key) === 'clear' ? t`Clears the setting` : formatValue(key, values[key]) }),
                        change && create('small', { class: 'cpm-changed', text: t`Now: ${formatValue(key, change.live) || t`Not set`}` }),
                    ]),
                ]);
            })),
            kept.length > 0 && create('p', { class: 'cpm-hint cpm-value-rest', text: t`Keeps what is current: ${kept.map(({ key }) => getFieldLabel(key)).join(', ')}` }),
        ].filter(Boolean);
    });
}

/**
 * Every setting that a profile with several parts ends up with, and where it comes from.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
function renderOrigins({ operations, live }, profile) {
    const isSelected = operations.getSelectedId() === profile.id;
    const { entries, fields } = operations.resolve(profile.id, isSelected && live ? getManualLayer(getLoadedSetup(operations), live) : undefined);
    const names = new Map();
    const collect = (entry) => {
        names.set(entry.path, entry.kind === 'profile' ? t`Own settings` : entry.kind === 'connection' ? t`Connection of "${getEntryName(entry)}"` : getEntryName(entry));
        entry.children.forEach(collect);
    };
    entries.forEach(collect);
    const describe = (key, value) => getFieldEffect({ [key]: value }, key) === 'clear' ? t`Clears the setting` : formatValue(key, value);

    return FIELD_GROUPS.flatMap(group => {
        const used = SETUP_FIELDS.filter(field => field.group === group.key && fields[field.key]);
        return used.length ? [
            create('h4', { class: 'cpm-section-title', text: translate(group.label) }),
            create('dl', { class: 'cpm-values' }, used.map(({ key, icon: iconName }) => create('div', { class: 'cpm-value' }, [
                create('dt', {}, [icon(iconName), create('span', { text: getFieldLabel(key) })]),
                create('dd', {}, [
                    create('span', { class: 'cpm-value-text', text: describe(key, fields[key].value) }),
                    create('small', { text: t`From: ${names.get(fields[key].path)}` }),
                    ...fields[key].overridden.map(({ value, path }) => create('small', { class: 'cpm-quiet', text: t`Instead of ${describe(key, value)} from: ${names.get(path)}` })),
                ]),
            ]))),
        ] : [];
    });
}

/**
 * Compares the viewed profile with the live setup or with another profile.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
function renderCompare(manager, profile) {
    const others = manager.operations.list().filter(other => other.id !== profile.id && isCompletionProfile(other));
    const other = others.find(x => x.id === manager.compareId);
    const otherValues = other ? getSavedValues(other) : manager.live?.values ?? {};
    const rows = compareSetups(getSavedValues(profile), otherValues)
        // Few profiles save generation settings. The others have nothing to compare with the live setup.
        .filter(row => other || row.first !== undefined || !getField(row.key).generation)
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
 * What depends on a profile, and what it has in common with others.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed profile
 * @returns {Node[]} Content of the tab
 */
function renderUsage(manager, profile) {
    const dependents = findDependents(manager.operations, profile.id);
    const isWriter = isCompletionProfile(profile);
    const shared = isWriter ? findSharedValues(profile, manager.operations.list().filter(isCompletionProfile)) : [];
    return [
        create('h4', { class: 'cpm-section-title', text: t`Used by` }),
        dependents.length
            ? create('ul', { class: 'cpm-usage' }, dependents.map(({ icon: iconName, name, role, profileId }) => create('li', {}, [
                icon(iconName),
                profileId ? button({ key: `used-by:${profileId}:${iconName}`, text: name, onClick: () => manager.view(profileId) }) : create('span', { text: name }),
                role && create('small', { text: role }),
            ])))
            : create('p', { class: 'cpm-empty', text: t`No other profile, setting or extension has chosen this profile.` }),
        create('p', { class: 'cpm-hint', text: t`Quick Replies and scripts can use a profile by its name. They cannot be listed here, so check them before you rename or delete it.` }),
        isWriter && create('h4', { class: 'cpm-section-title', text: t`In common with other profiles` }),
        isWriter && (shared.length
            ? create('dl', { class: 'cpm-values' }, shared.map(({ key, value, profiles }) => create('div', { class: 'cpm-value' }, [
                create('dt', {}, [create('span', { text: getFieldLabel(key) })]),
                create('dd', {}, [
                    create('span', { class: 'cpm-value-text', text: formatValue(key, value) }),
                    create('span', { class: 'cpm-links' }, profiles.map(other => button({ key: `shared:${key}:${other.id}`, text: other.name, onClick: () => manager.view(other.id) }))),
                ]),
            ])))
            : create('p', { class: 'cpm-empty', text: t`No other profile has the same server, preset or templates.` })),
    ].filter(Boolean);
}
