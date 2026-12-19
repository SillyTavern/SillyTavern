import { findIncludeCycle } from '../../../connection-profiles/composition.js';
import { isCompletionProfile } from '../../../connection-profiles/model.js';
import { t } from '../../../i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../popup.js';
import { create } from './dom.js';
import { getLiveChanges } from './fields.js';
import { formatValue, getFieldLabel } from './format.js';
import { createProfileIcon, getSubtitle } from './library.js';
import { getPresetChanges } from './live.js';

/**
 * Asks for the name and the settings of a switch.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {import('./operations.js').StackEntry} [entry] Existing switch. Without one, the switch starts with the changes in the live setup.
 * @returns {Promise<import('./operations.js').SwitchDraft|null>} The switch, or null if it was canceled
 */
export async function editSwitch(manager, entry) {
    const { live } = manager;
    const selected = manager.getSelected();
    const changes = [...(selected ? getLiveChanges(selected, live.values) : []), ...getPresetChanges(live)]
        // A connection belongs together and cannot be changed one value at a time
        .filter(change => change.key !== 'custom-connection');
    const values = entry ? entry.values : Object.fromEntries(changes.map(change => [change.key, change.live]));
    const boxes = Object.entries(values).map(([key, value]) => {
        const box = create('input', { type: 'checkbox', name: 'setting', value: key });
        box.checked = true;
        return { key, value, box };
    });

    const onByDefault = create('input', { type: 'checkbox' });
    onByDefault.checked = entry?.onByDefault ?? false;
    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: entry ? t`Edit switch` : t`Make this a switch` }),
        create('div', { class: 'cpm-card cpm-choices' }, boxes.map(({ key, value, box }) => create('label', { class: 'checkbox_label' }, [
            box,
            create('span', {}, [create('strong', { text: getFieldLabel(key) }), ' ', create('span', { text: formatValue(key, value) })]),
        ]))),
        !boxes.length && create('p', { class: 'cpm-empty', text: t`Nothing is changed in the live setup. Change a setting first.` }),
        // In a group, the group decides which one is on
        !entry?.groupPath && create('label', { class: 'checkbox_label' }, [onByDefault, create('span', { text: t`On when the profile is loaded` })]),
        create('p', { text: t`Name of the switch:` }),
    ]);

    const popup = new Popup(content, POPUP_TYPE.INPUT, entry?.name ?? '', {
        okButton: t`Save`,
        leftAlign: true,
        onClosing: (closing) => {
            if (closing.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            if (!String(closing.value ?? '').trim()) {
                toastr.warning(t`Enter a name for the switch.`);
                return false;
            }
            if (!boxes.some(({ box }) => box.checked)) {
                toastr.warning(t`Choose at least one setting.`);
                return false;
            }
            return true;
        },
    });
    const name = await popup.show();
    if (typeof name !== 'string') return null;
    return {
        id: entry?.switchId,
        name: name.trim(),
        values: Object.fromEntries(boxes.filter(({ box }) => box.checked).map(({ key, value }) => [key, value])),
        onByDefault: onByDefault.checked,
    };
}

/**
 * Lets the user choose a profile to include or to put on top.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {'include'|'overlay'} purpose What the profile is for
 * @returns {Promise<string|null>} Profile id, or null if it was canceled
 */
export async function chooseProfile(manager, purpose) {
    const currentId = purpose === 'include' ? manager.viewedId : manager.operations.getSelectedId();
    const all = manager.operations.list();
    const profiles = all.filter(profile => profile.id !== currentId && isCompletionProfile(profile)
        && (purpose !== 'include' || !findIncludeCycle(all, currentId, profile.id)));
    /** @type {string|null} */
    let chosen = null;
    /** @type {Popup} */
    let popup = null;
    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: purpose === 'include' ? t`Include a profile` : t`Add a temporary overlay` }),
        create('p', { text: purpose === 'include' ? t`It is loaded together with this profile. Later changes to it arrive here too.` : t`It is applied on top of the current setup. The saved profile does not change.` }),
        create('div', { class: 'cpm-card' }, profiles.map(profile => create('button', {
            type: 'button', class: 'cpm-row interactable',
            on: { click: () => { chosen = profile.id; void popup.completeAffirmative(); } },
        }, [
            createProfileIcon(profile),
            create('span', { class: 'cpm-row-text' }, [create('span', { class: 'cpm-row-name', text: profile.name }), create('small', { text: getSubtitle(profile) })]),
        ]))),
        !profiles.length && create('p', { class: 'cpm-empty', text: t`There is no other profile.` }),
    ]);
    popup = new Popup(content, POPUP_TYPE.TEXT, '', { okButton: false, cancelButton: true, leftAlign: true, allowVerticalScrolling: true });
    await popup.show();
    return chosen;
}
