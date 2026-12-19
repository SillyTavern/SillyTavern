import { characters, getCurrentChatId, this_chid } from '../../../../script.js';
import { resolveComposition } from '../../../connection-profiles/composition.js';
import { isCompletionProfile } from '../../../connection-profiles/model.js';
import { deleteProfile, duplicateProfile, exportProfilesById, importProfilesFromData, saveProfile, setProfileDescription } from '../../../connection-profiles/store.js';
import { getActiveRoute, getPinnedProfileId, pinNextReply, ROUTE_SCOPES, setRoute, testRoute } from '../../decision-models/routing.js';
import { listDecisionProfiles } from '../../decision-models/service.js';
import { extension_settings } from '../../../extensions.js';
import { selected_group } from '../../../group-chats.js';
import { t } from '../../../i18n.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';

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
 * @property {(profileIds: string[]) => Promise<() => Promise<void>>} [shareConnection] Makes profiles use one saved connection. Checks again that nothing changes for them, and returns the way back.
 * @property {(baseId: string, variantId: string) => Promise<() => Promise<void>>} [addVariantAsPartial] Saves the differences of a profile to another one as a partial profile on top of that, turned off, and returns the way back
 * @property {{destination: () => string, ask: (request: object) => Promise<any>}} [assist] Optional model that sorts suggestions, with the name of where it runs
 */

/**
 * @typedef {object} PartialDraft
 * @property {string} [id] Id of an existing partial profile
 * @property {string} name Name
 * @property {string} description When to use it
 * @property {Record<string, any>} values All its settings by field key. Others are left alone when it is loaded.
 * @property {'cc'|'tc'} mode Mode of the API the values were made for
 * @property {string[]} onlyFor Profiles on which it is offered. Empty: all.
 * @property {string} [stackOn] Profile to put it on top of
 */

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
 * @param {string[]} ids Profiles that were added elsewhere
 */
function addToDropdown(ids) {
    const dropdown = /** @type {HTMLSelectElement} */ (document.getElementById('connection_profiles'));
    for (const profile of extension_settings.connectionManager.profiles.filter(x => ids.includes(x.id) && isCompletionProfile(x))) {
        const next = [...dropdown.options].slice(1).find(option => option.text.localeCompare(profile.name) > 0);
        dropdown.add(new Option(profile.name, profile.id), next ?? null);
    }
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
        if (profile && profiles.find(x => x.name === profile.name) !== profile) {
            throw new Error(t`Another profile has the same name. Choose it in the dropdown of the API panel, then rename it.`);
        }
        await SlashCommandParser.commands.profile.callback({ await: 'true', timeout: '0' }, profile?.name ?? '<None>');
        if ((extension_settings.connectionManager.selectedProfile ?? null) !== (id ?? null)) {
            throw new Error(t`The profile could not be loaded.`);
        }
    },
    create: press('create_connection_profile'),
    update: press('update_connection_profile'),
    edit: press('edit_connection_profile'),
    remove: press('delete_connection_profile'),
    resolve: (id, live) => resolveComposition({ profiles: extension_settings.connectionManager.profiles, profileId: id, live }),
    describe: setProfileDescription,
    duplicate: async (id) => {
        const copy = await duplicateProfile(id);
        addToDropdown([copy.id]);
        return copy.id;
    },
    save: async (data) => (await saveProfile(data)).id,
    removeById: deleteProfile,
    exportProfiles: exportProfilesById,
    importProfiles: async (data) => {
        const result = await importProfilesFromData(data);
        addToDropdown(result.profiles.map(profile => profile.id));
        return result;
    },
    listDeciders: listDecisionProfiles,
    routing: { getActive: getActiveRoute, getScopes, set: setRoute, getPinned: getPinnedProfileId, pin: pinNextReply, test: testRoute },
};
