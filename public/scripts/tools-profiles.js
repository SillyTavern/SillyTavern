import { saveSettingsDebounced } from '../script.js';
import { t } from './i18n.js';
import { power_user } from './power-user.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { enumTypes, SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { getSelectedToolsProfile, getToolStates, setToolState, toolEvents, TOOL_STATE } from './tool-access.js';
import { changeToolState, getToolEntries } from './tool-entries.js';
import { equalsIgnoreCaseAndAccents, isFalseBoolean, isTrueBoolean, uuidv4 } from './utils.js';

/** @typedef {import('./tool-access.js').ToolsProfile} ToolsProfile */

const NONE = '<None>';

function onProfilesChanged() {
    saveSettingsDebounced();
    toolEvents.dispatchEvent(new Event('change'));
}

/**
 * Gets what is on and off now. Includes tools that are not there right now, for example because their extension is turned off.
 * @returns {Record<string, string>} State of every entry by its id
 */
function getCurrentStates() {
    return { ...getToolStates(), ...Object.fromEntries(getToolEntries().map(({ id, state }) => [id, state])) };
}

/**
 * Finds a tools profile.
 * @param {string} value Id or name of the profile
 * @returns {ToolsProfile|undefined} The profile
 */
export function findToolsProfile(value) {
    const { profiles } = power_user.tools;
    return profiles.find(profile => profile.id === value) ?? profiles.find(profile => equalsIgnoreCaseAndAccents(profile.name, value));
}

/**
 * Checks a name for a tools profile.
 * @param {string} name The name
 * @param {ToolsProfile} [current] The profile that gets the name
 * @returns {string} The name
 */
function checkName(name, current) {
    const text = name.trim();
    if (!text) {
        throw new Error(t`The tools profile needs a name.`);
    }
    if (text === NONE || power_user.tools.profiles.some(profile => profile !== current && equalsIgnoreCaseAndAccents(profile.name, text))) {
        throw new Error(t`There already is a tools profile with the name "${text}".`);
    }
    return text;
}

/**
 * Adds a tools profile with everything that is on now, and selects it.
 * @param {string} name Name of the profile
 */
export function createToolsProfile(name) {
    const profile = { id: uuidv4(), name: checkName(name), states: getCurrentStates() };
    power_user.tools.profiles.push(profile);
    power_user.tools.selectedProfile = profile.id;
    onProfilesChanged();
}

/**
 * @param {ToolsProfile} profile The profile
 * @param {string} name Its new name
 */
export function renameToolsProfile(profile, name) {
    profile.name = checkName(name, profile);
    onProfilesChanged();
}

/**
 * Stores what is on now in a profile.
 * @param {ToolsProfile} profile The profile
 */
export function updateToolsProfile(profile) {
    profile.states = getCurrentStates();
    onProfilesChanged();
}

/**
 * Removes a profile. The tools stay like they are.
 * @param {ToolsProfile} profile The profile
 */
export function deleteToolsProfile(profile) {
    const { tools } = power_user;
    tools.profiles = tools.profiles.filter(x => x !== profile);
    if (tools.selectedProfile === profile.id) {
        tools.selectedProfile = '';
    }
    onProfilesChanged();
}

/**
 * Selects a profile and turns everything on or off like it says. What the profile does not know is turned off.
 * @param {ToolsProfile|null} profile The profile, or null to use none and keep the tools like they are
 * @returns {Promise<void>} Done when all connections that were turned on have answered
 */
export async function selectToolsProfile(profile) {
    power_user.tools.selectedProfile = profile?.id ?? '';
    onProfilesChanged();
    if (!profile) {
        return;
    }
    const getState = id => Object.values(TOOL_STATE).includes(profile.states[id]) ? profile.states[id] : TOOL_STATE.OFF;
    const entries = getToolEntries();
    const missing = Object.keys({ ...getToolStates(), ...profile.states }).filter(id => !entries.some(entry => entry.id === id));
    missing.forEach(id => setToolState(id, getState(id)));
    await Promise.all(entries.map(entry => {
        const state = getState(entry.id);
        return state === entry.state ? setToolState(entry.id, state) : changeToolState(entry, state);
    }));
}

/**
 * Checks whether something was turned on or off since a profile was selected or saved.
 * @param {ToolsProfile} profile The profile
 * @returns {boolean} Whether the tools differ from the profile
 */
export function isToolsProfileChanged(profile) {
    return getToolEntries().some(({ id, state }) => (profile.states[id] ?? TOOL_STATE.OFF) !== state);
}

/** Registers the command that selects a tools profile. Connection profiles use it too. */
export function registerToolsProfileCommand() {
    const createFlag = (name, description, defaultValue) => SlashCommandNamedArgument.fromProps({
        name, description, defaultValue,
        typeList: [ARGUMENT_TYPE.BOOLEAN],
        enumProvider: commonEnumProviders.boolean('trueFalse'),
    });
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'tools-profile',
        returns: t`ID of the selected tools profile, or nothing if none is selected`,
        namedArgumentList: [
            createFlag('await', t`wait until all MCP connections that were turned on have answered`, 'true'),
            createFlag('quiet', t`show no message if the profile does not exist`, 'false'),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`name or ID of the tools profile`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: () => [new SlashCommandEnumValue(NONE), ...power_user.tools.profiles.map(x => new SlashCommandEnumValue(x.name, null, enumTypes.enum, enumIcons.preset))],
            }),
        ],
        helpString: `
            <div>${t`Selects a tools profile, which decides what tools and MCP connections are on. Gets the selected one if no name is given.`}</div>
            <div>
                <strong>${t`Example:`}</strong>
                <ul><li><pre><code class="language-stscript">/tools-profile Research</code></pre></li></ul>
            </div>
        `,
        callback: async (args, value) => {
            const name = String(value ?? '').trim();
            const profile = findToolsProfile(name);
            if (name && !profile && name !== NONE) {
                !isTrueBoolean(String(args.quiet)) && toastr.warning(t`There is no tools profile with the name "${name}".`);
                return '';
            }
            if (name) {
                const selection = selectToolsProfile(profile ?? null);
                if (!isFalseBoolean(String(args.await))) {
                    await selection;
                }
            }
            return getSelectedToolsProfile()?.id ?? '';
        },
    }));
}
