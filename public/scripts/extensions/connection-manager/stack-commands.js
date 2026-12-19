import { NO_OPTION } from '../../connection-profiles/composition.js';
import { quietArgument, readJson, readNumber, readProfile, runCommand, suggestProfiles } from '../../connection-profiles/commands.js';
import { isCompletionProfile } from '../../connection-profiles/model.js';
import { getProfileById } from '../../connection-profiles/store.js';
import { t } from '../../i18n.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue, enumTypes } from '../../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { isFalseBoolean, isTrueBoolean } from '../../utils.js';
import { addToProfileStack, chooseInProfileStack, getSharedConnection, getStack, getStackChoice, moveInProfileStack, removeFromProfileStack, savePartialProfile, setSharedConnection, setStackedEnabled } from './stacks.js';

/** Scripts write this for no profile, like in /profile. */
const NONE = '<None>';

/** @param {any} value Argument */
const isTrue = value => isTrueBoolean(String(value ?? ''));
/** @param {any} value Argument */
const readText = value => String(value ?? '').trim();
/** @param {any} args Named arguments */
const readTarget = args => ({ save: isTrue(args.save), profile: readProfile(args.profile) });
/** @param {import('./stacks.js').StackEntryInfo[]} stack Stack */
const toNames = stack => JSON.stringify(stack.map(x => x.name));

/** @returns {import('./stacks.js').StackEntryInfo[]} All places in the stack in use */
function getPlaces() {
    /** @type {(stack: import('./stacks.js').StackEntryInfo[]) => import('./stacks.js').StackEntryInfo[]} */
    const flatten = stack => stack.flatMap(x => [x, ...flatten(x.stack)]);
    return flatten(getStack());
}

/** @param {import('./stacks.js').StackEntryInfo} place Place */
const suggestPlace = place => new SlashCommandEnumValue(place.name, place.enabled ? t`on` : t`off`, enumTypes.name, enumIcons.server);
const suggestStacked = () => getPlaces().map(suggestPlace);
const suggestAdaptive = () => getPlaces().filter(x => x.choice).map(suggestPlace);
const suggestOptions = () => getPlaces().flatMap(x => x.choice?.options ?? []).map(x => new SlashCommandEnumValue(x.name, null, enumTypes.name, enumIcons.server));

const profileArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'profile',
    description: t`use the saved stack of this profile instead of the one in use`,
    typeList: [ARGUMENT_TYPE.STRING],
    enumProvider: suggestProfiles(isCompletionProfile),
});
const targetArguments = () => [
    SlashCommandNamedArgument.fromProps({
        name: 'save',
        description: t`save it in the selected profile. Otherwise it is only for now, and gone when a profile is loaded`,
        typeList: [ARGUMENT_TYPE.BOOLEAN],
        defaultValue: 'false',
        enumList: commonEnumProviders.boolean('trueFalse')(),
    }),
    profileArgument(),
    quietArgument(),
];
const stackedArgument = () => SlashCommandArgument.fromProps({ description: t`name of a profile in the stack`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: suggestStacked });

/**
 * @param {any} value Argument
 * @returns {boolean|null} Wanted state, or null to switch it
 */
function readState(value) {
    const text = readText(value).toLowerCase();
    if (!text || text === 'toggle') return null;
    if (isTrueBoolean(text)) return true;
    if (isFalseBoolean(text)) return false;
    throw new Error(t`The argument "${'state'}" must be on, off or toggle.`);
}

/** Adds the commands for what is on top of a connection profile. */
export function initStackCommands() {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack',
        callback: async (args) => await runCommand(args, async () => {
            const stack = getStack(readProfile(args.profile));
            return args.return === 'object' ? JSON.stringify(stack) : toNames(stack.filter(x => x.enabled));
        }),
        returns: t`a list with the names of the profiles that are on, from lowest to highest`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'return',
                description: t`what to return`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'names',
                enumList: [
                    new SlashCommandEnumValue('names', t`Names of the profiles that are on`, enumTypes.name, enumIcons.array),
                    new SlashCommandEnumValue('object', t`Everything about each profile in the stack, also those that are off`, enumTypes.variable, enumIcons.dictionary),
                ],
            }),
            profileArgument(),
            quietArgument(),
        ],
        helpString: `<div>${t`Gets what is on top of the connection profile in use. The last one wins.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-add',
        callback: async (args, value) => await runCommand(args, async () => {
            const id = readProfile(value);
            if (!id) throw new Error(t`Enter the name of a profile.`);
            return toNames((await addToProfileStack(id, readTarget(args))).filter(x => x.enabled));
        }),
        returns: t`a list with the names of the profiles that are on afterwards`,
        namedArgumentList: targetArguments(),
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile to put on top`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: suggestProfiles(x => x.kind !== 'decision') }),
        ],
        helpString: `<div>${t`Puts a connection profile on top of the one in use. If it is already in the stack, it is turned on.`}</div>
            <div><strong>${t`Example:`}</strong> <pre><code class="language-stscript">/profile-stack-add Calm</code></pre></div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-remove',
        callback: async (args, value) => await runCommand(args, async () => toNames((await removeFromProfileStack(readText(value), readTarget(args))).filter(x => x.enabled))),
        returns: t`a list with the names of the profiles that are on afterwards`,
        namedArgumentList: targetArguments(),
        unnamedArgumentList: [stackedArgument()],
        helpString: `<div>${t`Takes a profile out of the stack. Without "save", only one that was put there for now. The profile itself is not deleted.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-toggle',
        callback: async (args, value) => await runCommand(args, async () => String(await setStackedEnabled(readText(value), readState(args.state), readTarget(args)))),
        returns: t`whether the profile is on afterwards`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'state', description: t`on, off, or the opposite of now`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'toggle', enumList: commonEnumProviders.boolean('onOffToggle')() }),
            ...targetArguments(),
        ],
        unnamedArgumentList: [stackedArgument()],
        helpString: `<div>${t`Turns a profile in the stack on or off.`}</div>
            <div><strong>${t`Example:`}</strong> <pre><code class="language-stscript">/profile-stack-toggle state=off Calm</code></pre></div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-choose',
        callback: async (args, value) => await runCommand(args, async () => {
            const place = readText(args.adaptive);
            const name = readText(value);
            const choice = isTrue(args.auto) ? await chooseInProfileStack(place, null)
                : name ? await chooseInProfileStack(place, name === NONE ? NO_OPTION : name)
                    : getStackChoice(place);
            return choice.name || NONE;
        }),
        returns: t`the name of the profile it stands for, or ${NONE}. While a decision model chooses, this is the fallback`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'adaptive', description: t`name of the adaptive profile. Not needed if there is only one in the stack`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: suggestAdaptive }),
            SlashCommandNamedArgument.fromProps({ name: 'auto', description: t`let the decision model choose for each reply again`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of one of its profiles, or ${NONE} for none of them`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: suggestOptions }),
        ],
        helpString: `<div>${t`Chooses what an adaptive profile in the stack stands for, until a profile is loaded. Without a name, it gets the current one.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-move',
        callback: async (args, value) => await runCommand(args, async () => toNames(await moveInProfileStack(readText(value), readNumber(args.by, 'by') ?? 1, readTarget(args)))),
        returns: t`a list with the names of all profiles in the stack afterwards, from lowest to highest`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'by', description: t`how many places higher, or lower if it is negative`, typeList: [ARGUMENT_TYPE.NUMBER], defaultValue: '1' }),
            ...targetArguments(),
        ],
        unnamedArgumentList: [stackedArgument()],
        helpString: `<div>${t`Changes the order of the stack. The last profile wins. Without "save", only the order of those that were put there for now.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-partial',
        callback: async (args, value) => await runCommand(args, async () => {
            const id = await savePartialProfile({
                name: readText(value),
                values: readJson(args.values, 'values'),
                settings: readJson(args.settings, 'settings'),
                description: args.description === undefined ? undefined : readText(args.description),
                onlyFor: readJson(args.only_for, 'only_for'),
            });
            return getProfileById(id)?.name ?? '';
        }),
        returns: t`the name of the profile`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'values', description: t`settings with their values, as JSON`, typeList: [ARGUMENT_TYPE.DICTIONARY] }),
            SlashCommandNamedArgument.fromProps({ name: 'settings', description: t`JSON list of settings to take from what is in use`, typeList: [ARGUMENT_TYPE.LIST] }),
            SlashCommandNamedArgument.fromProps({ name: 'description', description: t`when to use it`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'only_for', description: t`JSON list of the profiles it is offered for. Empty list: all`, typeList: [ARGUMENT_TYPE.LIST] }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the partial profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        helpString: `<div>${t`Creates or changes a partial profile. It has only a few settings, and is made to be put on top of others. Without "values" and "settings", it gets what you changed since the selected profile was loaded.`}</div>
            <div><strong>${t`Example:`}</strong> <pre><code class="language-stscript">/profile-partial values={"temperature":0.4} Calm | /profile-stack-add</code></pre></div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-connection',
        callback: async (args, value) => await runCommand(args, async () => {
            const profile = readProfile(args.profile);
            const name = readText(value);
            if (name) await setSharedConnection(name === NONE ? null : name, profile);
            return getProfileById(getSharedConnection(profile))?.name ?? NONE;
        }),
        returns: t`the name of the profile whose connection is used, or ${NONE} if it has its own`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'profile', description: t`profile to change. Default: the selected one`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: suggestProfiles(isCompletionProfile) }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile with the connection, or ${NONE} for a connection of its own`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: suggestProfiles(isCompletionProfile) }),
        ],
        helpString: `<div>${t`Gets or sets whose connection a profile uses. Change the API or model there, and all profiles that use it follow.`}</div>`,
    }));
}
