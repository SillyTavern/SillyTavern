import { t } from '../../../i18n.js';
import { button, create, dropdown, icon, toggle } from './dom.js';
import { getLiveChanges, isSameValue, SETUP_FIELDS } from './fields.js';
import { formatValue, getFieldLabel } from './format.js';
import { describeGenerationControl, getExpectedGeneration, getLoadedSetup, getManualChanges } from './live.js';

/**
 * The setup in use: what is connected, the most used settings, and what was changed since loading.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @returns {Node[]} Content of the panel
 */
export function renderLive(manager) {
    const { live } = manager;
    if (!live) {
        return [create('p', { class: 'cpm-empty', text: t`Reading the current setup...` })];
    }

    const selected = manager.getSelected();
    const loaded = getLoadedSetup(manager.operations);
    const profileChanges = loaded ? getLiveChanges(loaded, live.values) : [];
    const expected = getExpectedGeneration(loaded, live);
    const controls = SETUP_FIELDS.filter(({ key, generation }) => generation && live.values[key] !== undefined);
    const isConnected = live.status !== 'no_connection';

    return [
        create('h3', { class: 'cpm-live-title' }, [icon('fa-sliders'), create('span', { text: t`Live setup` })]),
        create('div', { class: 'cpm-card cpm-connection' }, [
            create('div', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: live.values.model || t`No model selected` }),
                create('small', { text: [live.values.api ?? live.mainApi, live.mode === 'cc' ? t`Chat Completion` : t`Text Completion`].join(' · ') }),
            ]),
            create('span', { class: `cpm-chip ${isConnected ? 'cpm-chip-good' : ''}`, text: isConnected ? t`Connected` : t`Not connected` }),
        ]),
        create('p', { class: 'cpm-hint', text: selected ? t`Loaded from "${selected.name}". Changes here are used right away and are not saved into the profile.` : t`No profile is selected. Changes here are used right away.` }),

        profileChanges.length > 0 && create('h4', { class: 'cpm-section-title', text: t`Changed since loading` }),
        profileChanges.length > 0 && create('ul', { class: 'cpm-changes' }, profileChanges.map(({ key, saved, live: value }) => create('li', {}, [
            create('div', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: getFieldLabel(key) }),
                create('small', { text: t`${formatValue(key, value) || t`Not set`}, saved as ${formatValue(key, saved)}` }),
            ]),
            key !== 'custom-connection' && button({ key: `revert:${key}`, icon: 'fa-rotate-left', title: t`Set "${getFieldLabel(key)}" back to the saved value`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.revert(key) }),
        ]))),

        controls.length > 0 && create('h4', { class: 'cpm-section-title', text: t`Generation` }),
        ...controls.map(({ key, icon: iconName }) => renderControl(manager, key, iconName, expected[key])),

        manager.operations.savePartial && button({
            key: 'make-partial', icon: 'fa-puzzle-piece', text: t`Save as partial profile`, title: t`Save only some of these settings, to put them on top of any profile`,
            class: getManualChanges(loaded, live).length ? 'menu_button_default' : '', disabled: manager.busy, onClick: () => manager.editPartial(),
        }),
        button({ key: 'all-settings', icon: 'fa-sliders', text: t`All settings`, title: t`Close this window and open the AI response configuration`, onClick: () => manager.openAllSettings() }),
    ];
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {string} key Field key
 * @param {string} iconName Icon of the field
 * @param {{value: any, isPreset: boolean}|undefined} expected Value without manual changes
 * @returns {HTMLElement|null} Setting with its origin
 */
function renderControl(manager, key, iconName, expected) {
    const description = describeGenerationControl(key);
    if (!description) return null;

    const label = getFieldLabel(key);
    const value = manager.live.values[key];
    const id = `cpm_live_${key}`;
    const source = !expected ? '' : expected.isPreset ? t`Preset` : t`Profile`;
    const origin = expected && (isSameValue(key, expected.value, value)
        ? create('small', { class: 'cpm-origin', text: expected.isPreset ? manager.live.values.preset : source, title: expected.isPreset ? t`Comes from this settings preset` : t`Comes from the profile or its stack` })
        : button({
            key: `revert-preset:${key}`, icon: 'fa-rotate-left', text: `${source}: ${formatValue(key, expected.value)}`, class: 'cpm-origin cpm-changed', disabled: manager.busy,
            title: expected.isPreset ? t`Set "${label}" back to the value of the settings preset` : t`Set "${label}" back to the value of the profile`, onClick: () => manager.setGeneration(key, expected.value),
        }));

    if (description.type === 'toggle') {
        return create('div', { class: 'cpm-control cpm-control-inline' }, [
            create('span', { class: 'cpm-control-label' }, [icon(iconName), create('span', { text: label })]),
            origin,
            toggle({ key: `live:${key}`, label, checked: Boolean(value), disabled: manager.busy, onChange: (checked) => manager.setGeneration(key, checked) }),
        ]);
    }

    return create('div', { class: 'cpm-control' }, [
        create('div', { class: 'cpm-control-head' }, [
            create('label', { for: id, class: 'cpm-control-label' }, [icon(iconName), create('span', { text: label })]),
            origin,
        ]),
        description.type === 'choice'
            ? dropdown({ key: `live:${key}`, id, value: String(value), choices: description.choices, onChange: (choice) => manager.setGeneration(key, choice) })
            : renderNumber(manager, key, id, label, description, value),
    ]);
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {string} key Field key
 * @param {string} id Element id of the number input
 * @param {string} label Name of the setting
 * @param {{slider?: boolean, min?: string, max?: string, step?: string}} limits Limits of the existing control
 * @param {number} value Current value
 * @returns {HTMLElement} Slider and number input
 */
function renderNumber(manager, key, id, label, { slider: hasSlider, min, max, step }, value) {
    const number = create('input', { type: 'number', class: 'text_pole', id, min, max, step, 'data-key': `live:${key}`, on: { change: () => apply(number.value) } });
    const slider = hasSlider && create('input', { type: 'range', min, max, step, 'aria-label': label, 'data-key': `live-slider:${key}`, on: { input: () => { number.value = slider.value; }, change: () => apply(slider.value) } });
    number.value = String(value);
    number.dataset.shown = number.value;
    if (slider) {
        slider.value = String(value);
        slider.dataset.shown = slider.value;
    }

    function apply(text) {
        const parsed = Number(text);
        if (text === '' || !Number.isFinite(parsed)) {
            number.value = String(value);
            return;
        }
        manager.setGeneration(key, Math.min(Math.max(parsed, Number(min || -Infinity)), Number(max || Infinity)));
    }
    return create('div', { class: 'cpm-number' }, [slider, number]);
}
