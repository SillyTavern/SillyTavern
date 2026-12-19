import { t } from '../i18n.js';
import { SlashCommand } from '../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from '../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue, enumTypes } from '../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from '../slash-commands/SlashCommandParser.js';
import { isTrueBoolean } from '../utils.js';
import { deleteUnselectedProfile } from './composition-store.js';
import { isCompletionProfile } from './model.js';
import { deleteProfile, duplicateProfile, exportProfilesById, findProfile, getProfileById, getProfiles, importProfilesFromData, setProfileDescription } from './store.js';

/**
 * Commands for profiles of every kind, and what the commands of the Connection Manager and of Decision Models have in common.
 */

/**
 * @param {(profile: any) => boolean} [isOffered] Which profiles to suggest
 * @returns {() => SlashCommandEnumValue[]} Suggestions for a profile name
 */
export const suggestProfiles = (isOffered = () => true) => () => getProfiles().filter(isOffered).map(x => new SlashCommandEnumValue(x.name, x.description || null, enumTypes.name, enumIcons.server));

/**
 * Gets the profile a script author named. Only the id or the exact name counts.
 * @param {any} value Id or name
 * @returns {string|undefined} Profile id, or undefined if none was given
 */
export function readProfile(value) {
    const name = String(value ?? '').trim();
    if (!name) return undefined;
    const profile = findProfile(name);
    if (!profile) throw new Error(t`There is no connection profile with the name "${name}".`);
    return profile.id;
}

/**
 * @param {any} value Argument
 * @param {string} name Name of the argument, for the message
 * @returns {any} Parsed JSON, or undefined if the argument is empty
 */
export function readJson(value, name) {
    const text = String(value ?? '').trim();
    if (!text) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        throw new Error(t`The argument "${name}" must be JSON. If it has spaces, put it in a variable first.`);
    }
}

/**
 * @param {any} value Argument
 * @param {string} name Name of the argument, for the message
 * @returns {number|undefined} Number, or undefined if the argument is empty
 */
export function readNumber(value, name) {
    const text = String(value ?? '').trim();
    if (!text) return undefined;
    const number = Number(text);
    if (!Number.isFinite(number)) throw new Error(t`The argument "${name}" must be a number.`);
    return number;
}

/**
 * Runs the work of a command. A failure shows a message and returns an empty text, so a script can tell it from every answer.
 * @param {any} args Named arguments of the command
 * @param {(signal: AbortSignal) => Promise<string>} work Work to do
 * @param {string} [title] Title of the message
 * @returns {Promise<string>} Result for the pipe
 */
export async function runCommand(args, work, title = t`Connection Profiles`) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    args._abortController?.addEventListener('abort', onAbort);
    try {
        return await work(controller.signal);
    } catch (error) {
        console.warn(`${title}: command failed`, error);
        if (!isTrueBoolean(String(args.quiet ?? ''))) toastr.warning(error.message, title);
        return '';
    } finally {
        args._abortController?.removeEventListener('abort', onAbort);
    }
}

export const quietArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'quiet',
    description: t`do not show a message if it fails`,
    typeList: [ARGUMENT_TYPE.BOOLEAN],
    defaultValue: 'false',
    enumList: commonEnumProviders.boolean('trueFalse')(),
});

/** Both extensions need these commands, so whichever starts first adds them. */
export function initProfileCommands() {
    if (Object.hasOwn(SlashCommandParser.commands, 'profile-description')) return;

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-description',
        callback: async (args, value) => await runCommand(args, async () => {
            const id = readProfile(args.profile);
            if (!id) throw new Error(t`The argument "${'profile'}" is missing.`);
            const text = String(value ?? '').trim();
            if (text || isTrueBoolean(String(args.clear ?? ''))) await setProfileDescription(id, text);
            return getProfileById(id)?.description ?? '';
        }),
        returns: t`the description`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'profile', description: t`name of the profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: suggestProfiles() }),
            SlashCommandNamedArgument.fromProps({ name: 'clear', description: t`remove the description`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`when to use this connection`, typeList: [ARGUMENT_TYPE.STRING] }),
        ],
        helpString: `<div>${t`Gets or sets the description of a connection profile. A decision model that chooses between profiles goes by it.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-duplicate',
        callback: async (args, value) => await runCommand(args, async () => {
            const id = readProfile(value);
            if (!id) throw new Error(t`Enter the name of a profile.`);
            return (await duplicateProfile(id, String(args.name ?? '').trim() || undefined)).name;
        }),
        returns: t`the name of the copy`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'name', description: t`name of the copy`, typeList: [ARGUMENT_TYPE.STRING] }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: suggestProfiles() }),
        ],
        helpString: `<div>${t`Copies a connection profile of any kind.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-delete',
        callback: async (args, value) => await runCommand(args, async () => {
            const profile = getProfileById(readProfile(value) ?? '');
            if (!profile) throw new Error(t`Enter the name of a profile.`);
            await (isCompletionProfile(profile) ? deleteUnselectedProfile : deleteProfile)(profile.id);
            return profile.name;
        }),
        returns: t`the name of the deleted profile`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: suggestProfiles() }),
        ],
        helpString: `<div>${t`Deletes a connection profile of any kind, without asking. The profile in use cannot be deleted, select another one first.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-export',
        callback: async (args, value) => await runCommand(args, async () => {
            const text = String(value ?? '').trim();
            const names = text.startsWith('[') ? readJson(text, 'names') : [text];
            const ids = names.map(readProfile).filter(Boolean);
            if (!ids.length) throw new Error(t`Enter the name of a profile.`);
            return JSON.stringify(exportProfilesById(ids));
        }),
        returns: t`the profiles as JSON, in the format of an export file`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a profile, or a JSON list of names`, typeList: [ARGUMENT_TYPE.STRING, ARGUMENT_TYPE.LIST], isRequired: true, enumProvider: suggestProfiles(), forceEnum: false }),
        ],
        helpString: `<div>${t`Gets connection profiles as text that can be imported somewhere else. It has no keys.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-import',
        callback: async (args, value) => await runCommand(args, async () => {
            const { profiles, issues } = await importProfilesFromData(readJson(value, 'profiles'));
            const messages = issues.flatMap(x => x.issues.map(y => `${x.profile}: ${y.message}`));
            if (messages.length && !isTrueBoolean(String(args.quiet ?? ''))) toastr.warning(messages.join('\n'), t`Connection Profiles`);
            return JSON.stringify(profiles.map(x => x.name));
        }),
        returns: t`a list with the names of the new profiles`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`profiles as JSON, from /profile-export or an export file`, typeList: [ARGUMENT_TYPE.DICTIONARY], isRequired: true }),
        ],
        helpString: `<div>${t`Adds connection profiles from an export. Existing profiles are not changed.`}</div>`,
    }));
}
