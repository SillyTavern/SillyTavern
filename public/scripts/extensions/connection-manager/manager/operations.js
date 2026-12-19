import { extension_settings } from '../../../extensions.js';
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
 * @property {(id: string|null) => ResolvedStack} [resolve] Resolves a profile without applying it. Null resolves the live setup.
 * @property {(path: string, enabled: boolean) => Promise<void>} [setEnabled] Turns a switch or overlay on or off for now
 * @property {(profileId: string, draft: SwitchDraft) => Promise<void>} [saveSwitch] Creates a switch, or changes it when the draft has an id
 * @property {(profileId: string, switchId: string) => Promise<void>} [removeSwitch] Deletes a switch
 * @property {(profileId: string, includedId: string) => Promise<void>} [include] Links a profile into another one
 * @property {(path: string) => Promise<void>} [removeEntry] Removes an included profile or an overlay
 * @property {(path: string, offset: number) => Promise<void>} [moveEntry] Moves an entry earlier (-1) or later (1)
 * @property {(profileId: string) => Promise<void>} [addOverlay] Puts a profile on top of the live setup for now
 * @property {(profileIds: string[]) => Promise<() => Promise<void>>} [shareConnection] Makes profiles use one saved connection. Checks again that nothing changes for them, and returns the way back.
 * @property {(baseId: string, variantId: string) => Promise<() => Promise<void>>} [addVariantAsSwitch] Adds the differences of a profile to another one as a switch, and returns the way back
 * @property {{destination: () => string, ask: (request: object) => Promise<any>}} [assist] Optional model that sorts suggestions, with the name of where it runs
 */

/**
 * @typedef {object} SwitchDraft
 * @property {string} [id] Id of an existing switch
 * @property {string} name Name
 * @property {Record<string, any>} values Values by field key
 * @property {boolean} onByDefault Whether the switch is on when the profile is loaded
 */

/**
 * One place in a resolved stack. A profile that is included twice has two entries.
 * @typedef {object} StackEntry
 * @property {string} path Identifies this place in the stack
 * @property {'profile'|'include'|'switch'|'overlay'|'manual'} kind What it is
 * @property {string} name Name
 * @property {string} [profileId] The profile it stands for, or that holds the switch
 * @property {string} [switchId] Id of the switch
 * @property {'active'|'partial'|'overridden'|'disabled'|'missing'|'incompatible'} status Effect on the result
 * @property {number} active Number of its values that have an effect
 * @property {number} total Number of values it has
 * @property {Record<string, any>} values Its own values by field key
 * @property {boolean} [onByDefault] Whether a switch is on when the profile is loaded
 * @property {string} [reason] Why it is missing or incompatible
 * @property {StackEntry[]} children Entries it brings along, in the order they apply
 */

/**
 * @typedef {object} ResolvedStack
 * @property {StackEntry[]} entries Entries from lowest to highest priority
 * @property {Record<string, {value: any, path: string, overridden: {value: any, path: string}[]}>} fields For each setting the value in effect, the entry it comes from, and the values below it from highest to lowest
 */

/**
 * @param {string} id Element id of a button in the API drawer
 * @returns {() => void} Function that uses the button
 */
const press = (id) => () => document.getElementById(id).click();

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
};
