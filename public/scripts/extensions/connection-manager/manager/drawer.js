import { event_types, eventSource } from '../../../../script.js';
import { debounce_timeout } from '../../../constants.js';
import { t } from '../../../i18n.js';
import { debounce } from '../../../utils.js';
import { button, create, dropdown, redraw, toggle } from './dom.js';
import { getLoadedSetup, getManualChanges, readLiveSetup } from './live.js';
import { ConnectionProfileManager } from './manager.js';
import { summarizeValues } from './format.js';
import { drawerOperations } from './operations.js';
import { getScopeNames } from './special.js';
import { describeIssues, getChoiceList, getEntryName } from './stack.js';
import { addSwipeWith } from './writer.js';

/**
 * Adds the manager to the Connection Profiles section of the API drawer. Everything that was there
 * before stays as it is. Mounting it again replaces the earlier one.
 * @param {import('./operations.js').ProfileOperations} [operations] What the manager can do with profiles
 * @returns {ConnectionProfileManager} The manager
 */
export function mountProfileManager(operations = drawerOperations) {
    const manager = new ConnectionProfileManager(operations);
    const region = create('div', { id: 'connection_profile_quick', class: 'cpm-quick' });
    document.getElementById('connection_profile_quick')?.remove();
    document.getElementById('connection_profile_details_content').before(region);

    let revision = 0;
    const update = async () => {
        const current = ++revision;
        const selected = manager.getSelected();
        // Without a profile there is nothing to compare with
        const live = selected ? await readLiveSetup() : null;
        if (current !== revision) return;
        const changes = live ? getManualChanges(getLoadedSetup(operations), live).length : 0;
        redraw(region, [
            create('div', { class: 'cpm-quick-row' }, [
                button({ key: 'manage', icon: 'fa-layer-group', text: t`Manage profiles`, onClick: () => manager.open().then(update) }),
                changes > 0 && create('small', { class: 'cpm-changed', text: t`Changed since loading: ${changes}`, title: t`These changes are in use, but not saved in the profile.` }),
            ]),
            ...renderWriter(manager, update),
            ...renderStackControls(manager, update),
        ]);
    };

    const updateSoon = debounce(update, debounce_timeout.standard);
    [
        event_types.CONNECTION_PROFILE_LOADED, event_types.CONNECTION_PROFILE_CREATED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED,
        event_types.SETTINGS_UPDATED, event_types.PRESET_CHANGED, event_types.MAIN_API_CHANGED,
        // Each chat, character and group can have its own adaptive profile
        event_types.CHAT_CHANGED,
    ].forEach(event => eventSource.on(event, updateSoon));
    // A profile chosen for one reply is used up by it. Reading the whole setup for every reply would be too much.
    [event_types.MESSAGE_RECEIVED, event_types.GENERATION_ENDED].forEach(event => eventSource.on(event, () => {
        if (region.querySelector('[data-key="unpin"]')) updateSoon();
    }));
    addSwipeWith(operations);
    void update();
    return manager;
}

/**
 * Who writes replies, if it is not the selected connection.
 * @param {ConnectionProfileManager} manager The manager
 * @param {() => Promise<void>} update Draws the section again
 * @returns {Node[]} Rows
 */
function renderWriter({ operations }, update) {
    if (!operations.routing) return [];
    const getName = id => operations.list().find(profile => profile.id === id)?.name;
    const pinned = getName(operations.routing.getPinned());
    const active = operations.routing.getActive();
    const adaptive = active && getName(active.profileId);
    return [
        pinned && create('div', { class: 'cpm-quick-row' }, [
            create('span', { class: 'cpm-row-text' }, [create('span', { class: 'cpm-row-name', text: t`Next reply: ${pinned}` })]),
            button({ key: 'unpin', icon: 'fa-xmark', title: t`Do not use another profile for the next reply`, onClick: () => {
                operations.routing.pin('');
                void update();
            } }),
        ]),
        adaptive && create('div', { class: 'cpm-quick-row' }, [
            create('span', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: t`${adaptive} chooses who writes` }),
                create('small', { text: getScopeNames()[active.scope] }),
            ]),
        ]),
    ].filter(Boolean);
}

/**
 * The stack of the selected profile, for quick access. The highest profile is the first one.
 * @param {ConnectionProfileManager} manager The manager
 * @param {() => Promise<void>} update Draws the section again
 * @returns {Node[]} Rows
 */
function renderStackControls({ operations }, update) {
    const selectedId = operations.getSelectedId();
    if (!operations.resolve || !operations.setEnabled || !selectedId) return [];
    const { entries } = operations.resolve(selectedId);
    const stacked = [...entries.flatMap(entry => entry.kind === 'profile' ? entry.children : entry)].filter(entry => entry.kind === 'stacked');
    const apply = async (action) => {
        try {
            await action();
        } catch (error) {
            toastr.error(error.message, t`Connection Profiles`);
        }
        await update();
    };
    return stacked.reverse().map(entry => {
        const { path, choice } = entry;
        const name = getEntryName(entry);
        const isOn = entry.status !== 'disabled';
        const choices = choice ? getChoiceList(choice) : [];
        return create('div', { class: 'cpm-quick-row' }, [
            create('span', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: name }),
                !choice && create('small', { text: describeIssues(entry) || summarizeValues(entry.values) }),
            ]),
            choice && isOn && operations.setChoice && dropdown({
                key: `choice:${path}`, label: name,
                value: choices.find(x => x.isChosen)?.id ?? '',
                choices: choices.map(x => ({ value: x.id, label: x.name })),
                onChange: (id) => apply(() => operations.setChoice(path, id)),
            }),
            toggle({ key: path, label: name, checked: isOn, onChange: (on) => apply(() => operations.setEnabled(path, on)) }),
        ]);
    });
}
