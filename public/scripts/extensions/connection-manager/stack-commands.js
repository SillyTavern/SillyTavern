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
const suggestPlace = place => new SlashCommandEnumValue(place.name, place.enabled ? t`enabled` : t`disabled`, enumTypes.name, enumIcons.server);
const suggestStacked = () => getPlaces().map(suggestPlace);
const suggestAdaptive = () => getPlaces().filter(x => x.choice).map(suggestPlace);
const suggestOptions = () => getPlaces().flatMap(x => x.choice?.options ?? []).map(x => new SlashCommandEnumValue(x.name, null, enumTypes.name, enumIcons.server));

const profileArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'profile',
    description: t`profile whose saved stack is used. Default: the current stack`,
    typeList: [ARGUMENT_TYPE.STRING],
    enumProvider: suggestProfiles(isCompletionProfile),
});
const targetArguments = () => [
    SlashCommandNamedArgument.fromProps({
        name: 'save',
        description: t`save the change to the selected profile. Unsaved changes are lost when a profile is loaded`,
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
        returns: t`JSON list of the names of the enabled profiles, from lowest to highest`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'return',
                description: t`what to return`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'names',
                enumList: [
                    new SlashCommandEnumValue('names', t`Names of the enabled profiles`, enumTypes.name, enumIcons.array),
                    new SlashCommandEnumValue('object', t`All details of every profile in the stack, including disabled ones`, enumTypes.variable, enumIcons.dictionary),
                ],
            }),
            profileArgument(),
            quietArgument(),
        ],
        helpString: `<div>${t`Gets the stack of the connection profile in use.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-add',
        callback: async (args, value) => await runCommand(args, async () => {
            const id = readProfile(value);
            if (!id) throw new Error(t`Enter the name of a profile.`);
            return toNames((await addToProfileStack(id, readTarget(args))).filter(x => x.enabled));
        }),
        returns: t`JSON list of the names of the enabled profiles`,
        namedArgumentList: targetArguments(),
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile to add`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: suggestProfiles(x => x.kind !== 'decision') }),
        ],
        helpString: `<div>${t`Adds a connection profile to the top of the stack, or enables it if it is already there.`}</div>
            <div><strong>${t`Example:`}</strong> <pre><code class="language-stscript">/profile-stack-add Calm</code></pre></div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-remove',
        callback: async (args, value) => await runCommand(args, async () => toNames((await removeFromProfileStack(readText(value), readTarget(args))).filter(x => x.enabled))),
        returns: t`JSON list of the names of the enabled profiles`,
        namedArgumentList: targetArguments(),
        unnamedArgumentList: [stackedArgument()],
        helpString: `<div>${t`Removes a profile from the stack. Saved ones require save=true.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-toggle',
        callback: async (args, value) => await runCommand(args, async () => String(await setStackedEnabled(readText(value), readState(args.state), readTarget(args)))),
        returns: t`whether the profile is enabled`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'state', description: t`new state: on, off, or toggle`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'toggle', enumList: commonEnumProviders.boolean('onOffToggle')() }),
            ...targetArguments(),
        ],
        unnamedArgumentList: [stackedArgument()],
        helpString: `<div>${t`Enables or disables a profile in the stack.`}</div>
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
        returns: t`the name of the chosen partial profile, or ${NONE}. With auto=true: the fallback`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'adaptive', description: t`name of the adaptive profile. Default: the only one in the stack`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: suggestAdaptive }),
            SlashCommandNamedArgument.fromProps({ name: 'auto', description: t`let the decision model choose for each reply`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of one of its partial profiles, or ${NONE} for none`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: suggestOptions }),
        ],
        helpString: `<div>${t`Gets or sets which partial profile an adaptive profile in the stack uses until a profile is loaded.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-stack-move',
        callback: async (args, value) => await runCommand(args, async () => toNames(await moveInProfileStack(readText(value), readNumber(args.by, 'by') ?? 1, readTarget(args)))),
        returns: t`JSON list of the names of all profiles in the stack, from lowest to highest`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'by', description: t`number of places to move up. Negative values move down`, typeList: [ARGUMENT_TYPE.NUMBER], defaultValue: '1' }),
            ...targetArguments(),
        ],
        unnamedArgumentList: [stackedArgument()],
        helpString: `<div>${t`Moves a profile up or down in the stack. Saved ones require save=true.`}</div>`,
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
            SlashCommandNamedArgument.fromProps({ name: 'values', description: t`JSON object of settings and their values`, typeList: [ARGUMENT_TYPE.DICTIONARY] }),
            SlashCommandNamedArgument.fromProps({ name: 'settings', description: t`JSON list of settings to copy from the live setup`, typeList: [ARGUMENT_TYPE.LIST] }),
            SlashCommandNamedArgument.fromProps({ name: 'description', description: t`when to use this profile`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'only_for', description: t`JSON list of the profiles it is available for. Empty list: all`, typeList: [ARGUMENT_TYPE.LIST] }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the partial profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        helpString: `<div>${t`Creates or updates a partial profile. Without values and settings, saves the changes made since the selected profile was loaded.`}</div>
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
            SlashCommandArgument.fromProps({ description: t`name of the profile whose connection to use, or ${NONE} for its own connection`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: suggestProfiles(isCompletionProfile) }),
        ],
        helpString: `<div>${t`Gets or sets the shared connection of a profile.`}</div>`,
    }));
}
