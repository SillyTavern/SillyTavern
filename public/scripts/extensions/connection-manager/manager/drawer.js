import { event_types, eventSource } from '../../../../script.js';
import { debounce_timeout } from '../../../constants.js';
import { t } from '../../../i18n.js';
import { debounce } from '../../../utils.js';
import { button, create, redraw, toggle } from './dom.js';
import { countChanges, readLiveSetup } from './live.js';
import { ConnectionProfileManager } from './manager.js';
import { drawerOperations } from './operations.js';
import { summarizeValues } from './stack.js';

/**
 * Adds the manager to the Connection Profiles section of the API drawer. Everything that was there
 * before stays as it is.
 * @param {import('./operations.js').ProfileOperations} [operations] What the manager can do with profiles
 * @returns {ConnectionProfileManager} The manager
 */
export function mountProfileManager(operations = drawerOperations) {
    const manager = new ConnectionProfileManager(operations);
    const region = create('div', { id: 'connection_profile_quick', class: 'cpm-quick' });
    document.getElementById('connection_profile_details_content').before(region);

    let revision = 0;
    const update = async () => {
        const current = ++revision;
        const selected = manager.getSelected();
        // Without a profile there is nothing to compare with
        const live = selected ? await readLiveSetup() : null;
        if (current !== revision) return;
        const changes = live ? countChanges(selected, live) : 0;
        redraw(region, [
            create('div', { class: 'cpm-quick-row' }, [
                button({ key: 'manage', icon: 'fa-layer-group', text: t`Manage profiles`, onClick: () => manager.open() }),
                changes > 0 && create('small', { class: 'cpm-changed', text: t`Changed since loading: ${changes}`, title: t`These changes are in use, but not saved in the profile.` }),
            ]),
            ...renderSwitches(manager, update),
        ]);
    };

    const updateSoon = debounce(update, debounce_timeout.standard);
    [
        event_types.CONNECTION_PROFILE_LOADED, event_types.CONNECTION_PROFILE_CREATED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED,
        event_types.SETTINGS_UPDATED, event_types.PRESET_CHANGED, event_types.MAIN_API_CHANGED,
    ].forEach(event => eventSource.on(event, updateSoon));
    void update();
    return manager;
}

/**
 * The switches of the selected profile, for quick access.
 * @param {ConnectionProfileManager} manager The manager
 * @param {() => Promise<void>} update Draws the section again
 * @returns {Node[]} Rows
 */
function renderSwitches({ operations }, update) {
    if (!operations.resolve || !operations.setEnabled || !operations.getSelectedId()) return [];
    const root = operations.resolve(null).entries.find(entry => entry.kind === 'profile');
    const switches = root?.children.filter(entry => entry.kind === 'switch') ?? [];
    return switches.map(entry => create('label', { class: 'cpm-quick-row' }, [
        create('span', { class: 'cpm-row-text' }, [
            create('span', { class: 'cpm-row-name', text: entry.name }),
            create('small', { text: summarizeValues(entry.values) }),
        ]),
        toggle({
            key: entry.path, label: entry.name, checked: entry.status !== 'disabled',
            onChange: async (on) => {
                try {
                    await operations.setEnabled(entry.path, on);
                } catch (error) {
                    toastr.error(error.message, t`Connection Profiles`);
                }
                await update();
            },
        }),
    ]));
}
