import { characters, event_types, eventSource, getCurrentChatId, this_chid } from '../../../../script.js';
import { resolveComposition } from '../../../connection-profiles/composition.js';
import {
    addToStack, addVariantAsPartial, deleteUnselectedProfile, getLastOrganize, getLiveLayers, keepEntry, moveEntry, removeEntry,
    saveEnabled, savePartialProfile, setLiveChoice, setLiveEnabled, setSharedConnection, shareConnection, stackForNow,
    undoLastOrganize,
} from '../../../connection-profiles/composition-store.js';
import { isCompletionProfile } from '../../../connection-profiles/model.js';
import { deleteProfile, duplicateProfile, exportProfilesById, importProfilesFromData, saveProfile, setProfileDescription } from '../../../connection-profiles/store.js';
import { getActiveRoute, getPinnedProfileId, pinNextReply, ROUTE_SCOPES, setRoute, testRoute } from '../../decision-models/routing.js';
import { listDecisionProfiles } from '../../decision-models/service.js';
import { extension_settings } from '../../../extensions.js';
import { selected_group } from '../../../group-chats.js';
import { t } from '../../../i18n.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
import { waitUntilCondition } from '../../../utils.js';
import { loadStack } from '../live-stack.js';
import { isSameValue } from './fields.js';

/**
 * Everything the manager can do with profiles. The views only use this object, so they never save,
 * resolve or apply a profile themselves.
 *
 * Actions marked as optional are missing when this version cannot do them. The views leave out
 * what belongs to a missing action.
 *
 * @typedef {object} ProfileOperations
 * @property {() => Record<string, any>[]} list All saved profiles
 * @property {() => string|null} getSelectedId Id of the selected profile
 * @property {(id: string|null) => Promise<void>} use Loads a profile, or clears the selection. Rejects if it fails.
 * @property {() => void} create Saves the live setup as a new profile. Asks for the name.
 * @property {() => void} update Saves the live setup into the selected profile
 * @property {() => void} edit Edits name and included settings of the selected profile
 * @property {() => void} remove Deletes the selected profile after a confirmation
 * @property {(id: string, live?: TemporaryLayers) => ResolvedStack} [resolve] Resolves a profile with its stack, without applying it. For the selected profile that includes what is on top for now, and `live` adds the manual changes.
 * @property {(id: string, description: string) => Promise<void>} [describe] Changes the description of a profile
 * @property {(id: string) => Promise<string>} [duplicate] Copies a profile and returns the id of the copy
 * @property {(data: Record<string, any>) => Promise<string>} [save] Creates or changes a decision or adaptive profile and returns its id. Rejects if it is not valid.
 * @property {(id: string) => Promise<void>} [removeById] Deletes a profile that is not selected. Without `savePartial`, only a decision or adaptive profile.
 * @property {(ids: string[]) => object} [exportProfiles] Content of an export file, without keys and request headers
 * @property {(data: any) => Promise<{profiles: {id: string, name: string}[], issues: {profile: string, issues: {message: string}[]}[]}>} [importProfiles] Adds the profiles of an export file
 * @property {() => {id: string, name: string}[]} [listDeciders] Profiles that can answer decisions
 * @property {RouteOperations} [routing] Which profile writes a reply
 * @property {(path: string, enabled: boolean) => Promise<void>} [setEnabled] Turns a stacked profile on or off for now
 * @property {(path: string, enabled: boolean) => Promise<void>} [saveEnabled] Saves whether a stacked profile is on when the stack is loaded
 * @property {(path: string, profileId: string) => Promise<void>} [setChoice] Chooses the candidate of a stacked adaptive profile for now. Empty leaves it to a decision for each reply.
 * @property {(draft: PartialDraft) => Promise<string>} [savePartial] Creates a partial profile, or changes the one with the id of the draft. Returns its id.
 * @property {(profileId: string, stackedId: string) => Promise<void>} [stack] Puts a profile on top of another one, and saves that
 * @property {(stackedId: string) => Promise<void>} [stackForNow] Puts a profile on top of the live setup, without saving that
 * @property {(path: string) => Promise<void>} [keepEntry] Saves a profile that is on top for now into the stack of the selected profile
 * @property {(path: string) => Promise<void>} [removeEntry] Takes a profile out of a stack
 * @property {(path: string, offset: number) => Promise<void>} [moveEntry] Moves a stacked profile higher (1) or lower (-1)
 * @property {(profileId: string, sharedId: string) => Promise<void>} [setConnection] Lets a profile use the connection of another one instead of its own. Empty gives it an own copy again. Its model stays if both use the same API.
 * @property {(profileIds: string[]) => Promise<void>} [shareConnection] Makes profiles use one saved connection. Checks again that nothing changes for them.
 * @property {(baseId: string, variantId: string) => Promise<void>} [addVariantAsPartial] Saves the differences of a profile to another one as a partial profile on top of that, turned off
 * @property {() => {type: 'connection'|'variant', count: number}|null} [getLastOrganize] The last of these two changes, as long as it can be taken back
 * @property {() => Promise<void>} [undoOrganize] Takes it back
 * @property {{destination: () => string, ask: (request: object) => Promise<any>}} [assist] Optional model that sorts suggestions, with the name of where it runs
 */

/** @typedef {import('../../../connection-profiles/composition-store.js').PartialDraft} PartialDraft */
/** @typedef {import('../../../connection-profiles/composition.js').CompositionEntry} StackEntry */
/** @typedef {import('../../../connection-profiles/composition.js').CompositionChoice} StackChoice */
/** @typedef {import('../../../connection-profiles/composition.js').ResolvedComposition} ResolvedStack */
/** @typedef {import('../../../connection-profiles/composition.js').TemporaryLayers} TemporaryLayers */

/**
 * @typedef {object} RouteOperations
 * @property {() => {scope: string, profileId: string}|null} getActive Adaptive profile in use, and the scope that chose it
 * @property {() => string[]} getScopes Scopes that exist right now, for example no group without an open group
 * @property {(profileId: string, scope: string) => void} set Uses an adaptive profile in a scope, or none with an empty id
 * @property {() => string} getPinned Profile that writes the next reply
 * @property {(profileId: string) => void} pin Lets a profile write the next reply. Empty removes the choice.
 * @property {(options: {routeId: string, live?: boolean}) => Promise<import('../../decision-models/routing.js').RouteTest>} test Checks the connections of an adaptive profile. Only a live test sends something.
 */

/**
 * Whether only the own connection settings of a profile would be used, and not what belongs to it.
 * @param {ProfileOperations} operations What this version can do
 * @param {Record<string, any>} profile Completion profile
 * @returns {boolean} True if a part of it would be left out
 */
export function isPartlyUsed(operations, profile) {
    return !operations.setEnabled && Boolean(profile.stack?.length || profile.connectionProfileId || Object.keys(profile.values ?? {}).length);
}

/** @returns {string[]} Scopes that exist right now */
function getScopes() {
    return [
        ROUTE_SCOPES.GLOBAL,
        selected_group ? ROUTE_SCOPES.GROUP : characters[this_chid] && ROUTE_SCOPES.CHARACTER,
        getCurrentChatId() && ROUTE_SCOPES.CHAT,
    ].filter(Boolean);
}

/**
 * @param {string} id Element id of a button in the API drawer
 * @returns {() => void} Function that uses the button
 */
const press = (id) => () => document.getElementById(id).click();

/**
 * The dropdown of the API drawer is only filled when the drawer itself changes the list.
 * @param {string[]} ids Profiles that were added, renamed or deleted elsewhere
 */
function updateDropdown(ids) {
    const dropdown = /** @type {HTMLSelectElement} */ (document.getElementById('connection_profiles'));
    const { profiles, selectedProfile } = extension_settings.connectionManager;
    for (const id of ids) {
        const profile = profiles.find(x => x.id === id && isCompletionProfile(x));
        [...dropdown.options].find(option => option.value === id)?.remove();
        if (!profile) continue;
        const next = [...dropdown.options].slice(1).find(option => option.text.localeCompare(profile.name) > 0);
        dropdown.add(new Option(profile.name, id, false, id === selectedProfile), next ?? null);
    }
}

/**
 * @param {string|null} id Profile
 * @param {TemporaryLayers} [live] Manual changes
 * @returns {ResolvedStack} The profile with its stack, and for the selected one with what is on top for now
 */
function resolve(id, live) {
    const { profiles, selectedProfile } = extension_settings.connectionManager;
    const isSelected = id === (selectedProfile ?? null);
    return resolveComposition({ profiles, profileId: id, live: isSelected ? { ...getLiveLayers(), ...live } : live });
}

/**
 * Loads what a change of a stack changed for the selected profile. Other settings stay, also the ones the user changed by hand.
 * @callback StackLoader
 * @param {string[]} keys Settings that are different now
 * @param {ResolvedStack} stack The selected profile with everything on top. A setting without a value there follows the settings preset again.
 * @returns {Promise<void>} Rejects if it fails, and then leaves the settings as they were
 */

/**
 * The actions for stacks. Without a way to load a stack, there are only the ones that save it.
 * @param {StackLoader} [load] Loads the changed settings of the selected profile
 * @returns {Partial<ProfileOperations>} Actions
 */
export function createStackOperations(load) {
    const getFields = () => {
        const stack = resolve(extension_settings.connectionManager.selectedProfile ?? null);
        return { stack, values: Object.fromEntries(Object.entries(stack.fields).map(([key, { value }]) => [key, value])) };
    };
    const loadChanges = async (before) => {
        const { stack, values } = getFields();
        const keys = [...new Set([...Object.keys(before), ...Object.keys(values)])].filter(key => !isSameValue(key, before[key], values[key]) || Object.hasOwn(before, key) !== Object.hasOwn(values, key));
        if (load && keys.length) await load(keys, stack);
    };
    /** Makes a change and loads it. If it cannot be loaded, the change is taken back. */
    const apply = async (/** @type {() => (() => any)|Promise<() => any>} */ change) => {
        const before = getFields().values;
        const undo = await change();
        try {
            await loadChanges(before);
        } catch (error) {
            await undo();
            throw error;
        }
        return async () => {
            const current = getFields().values;
            await undo();
            await loadChanges(current);
        };
    };
    /** Makes a change that can add or delete profiles */
    const updateList = async (/** @type {() => Promise<any>} */ change) => {
        const getIds = () => extension_settings.connectionManager.profiles.map(({ id }) => id);
        const before = getIds();
        await change();
        const after = getIds();
        updateDropdown([...before.filter(id => !after.includes(id)), ...after.filter(id => !before.includes(id))]);
    };

    return {
        savePartial: async (draft) => {
            const before = getFields().values;
            const id = await savePartialProfile(draft);
            updateDropdown([id]);
            await loadChanges(before);
            return id;
        },
        stack: async (profileId, stackedId) => { await apply(() => addToStack(profileId, stackedId)); },
        saveEnabled: async (path, enabled) => { await apply(() => saveEnabled(path, enabled)); },
        removeEntry: async (path) => { await apply(() => removeEntry(path)); },
        moveEntry: async (path, offset) => { await apply(() => moveEntry(path, offset)); },
        setConnection: async (profileId, sharedId) => { await apply(() => setSharedConnection(profileId, sharedId)); },
        shareConnection: async (profileIds) => { await apply(() => shareConnection(profileIds)); },
        addVariantAsPartial: (baseId, variantId) => updateList(() => apply(() => addVariantAsPartial(baseId, variantId))),
        getLastOrganize,
        undoOrganize: () => updateList(() => apply(undoLastOrganize)),
        ...(load ? {
            setEnabled: async (path, enabled) => { await apply(() => setLiveEnabled(path, enabled)); },
            setChoice: async (path, choice) => { await apply(() => setLiveChoice(path, choice)); },
            stackForNow: async (profileId) => { await apply(() => stackForNow(profileId)); },
            keepEntry: async (path) => { await apply(() => keepEntry(path)); },
        } : {}),
    };
}

/**
 * Uses what the Connection Profiles drawer and its commands already do, with the same events and messages.
 * @type {ProfileOperations}
 */
export const drawerOperations = {
    list: () => extension_settings.connectionManager.profiles,
    getSelectedId: () => extension_settings.connectionManager.selectedProfile,
    use: async (id) => {
        const { profiles } = extension_settings.connectionManager;
        const profile = profiles.find(x => x.id === id);
        if (id && !profile) {
            throw new Error(t`This profile no longer exists.`);
        }
        // The command finds the first profile with a name. Names are unique in the interface, but not in edited files.
        const isFound = !profile || profiles.find(x => x.name === profile.name) === profile;
        if (isFound) {
            await SlashCommandParser.commands.profile.callback({ await: 'true', timeout: '0' }, profile?.name ?? '<None>');
        } else {
            // The dropdown of the API drawer knows the id. It goes back to the earlier choice if that one fails.
            const dropdown = /** @type {HTMLSelectElement} */ (document.getElementById('connection_profiles'));
            let isLoaded = false;
            const onLoaded = () => { isLoaded = true; };
            eventSource.on(event_types.CONNECTION_PROFILE_LOADED, onLoaded);
            dropdown.value = id;
            dropdown.dispatchEvent(new Event('change'));
            await waitUntilCondition(() => isLoaded || dropdown.value !== id, 30000, 50, { rejectOnTimeout: false });
            eventSource.removeListener(event_types.CONNECTION_PROFILE_LOADED, onLoaded);
            // If it was already selected, the dropdown looks the same after a failure
            if (!isLoaded) throw new Error(t`The profile could not be loaded.`);
        }
        if ((extension_settings.connectionManager.selectedProfile ?? null) !== (id ?? null)) {
            throw new Error(t`The profile could not be loaded.`);
        }
    },
    create: press('create_connection_profile'),
    update: press('update_connection_profile'),
    edit: press('edit_connection_profile'),
    remove: press('delete_connection_profile'),
    resolve,
    describe: setProfileDescription,
    duplicate: async (id) => {
        const copy = await duplicateProfile(id);
        updateDropdown([copy.id]);
        return copy.id;
    },
    save: async (data) => (await saveProfile(data)).id,
    removeById: async (id) => {
        const isWriter = isCompletionProfile(extension_settings.connectionManager.profiles.find(x => x.id === id));
        await (isWriter ? deleteUnselectedProfile : deleteProfile)(id);
        updateDropdown([id]);
    },
    exportProfiles: exportProfilesById,
    importProfiles: async (data) => {
        const result = await importProfilesFromData(data);
        updateDropdown(result.profiles.map(profile => profile.id));
        return result;
    },
    listDeciders: listDecisionProfiles,
    ...createStackOperations(loadStack),
    routing: { getActive: getActiveRoute, getScopes, set: setRoute, getPinned: getPinnedProfileId, pin: pinNextReply, test: testRoute },
};
