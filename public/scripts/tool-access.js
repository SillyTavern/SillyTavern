import { saveSettingsDebounced } from '../script.js';
import { t } from './i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { power_user } from './power-user.js';

/** When the model gets a tool, or the tools of a connection. */
export const TOOL_STATE = {
    ALWAYS: 'always',
    /** The model has to look it up first, see tool-lookup.js */
    DEMAND: 'demand',
    OFF: 'off',
};

/** How a tool may run. */
export const TOOL_RULE = {
    FREE: 'free',
    ASK: 'ask',
    BLOCKED: 'blocked',
};

/** Name of the tool that looks up other tools. It is not listed, because it follows from the states of the others. */
export const FIND_TOOLS = 'find_tools';

const ALWAYS_ALLOW = POPUP_RESULT.CUSTOM1;

/** Sends a "change" event when a tool, a connection or its access changed. */
export const toolEvents = new EventTarget();

function onAccessChanged() {
    saveSettingsDebounced();
    toolEvents.dispatchEvent(new Event('change'));
}

/**
 * @typedef {object} ToolsProfile What is on and off, saved under a name.
 * @property {string} id Unique id
 * @property {string} name Name shown to the user
 * @property {Record<string, string>} states One of TOOL_STATE by the id of the entry
 */

/**
 * @returns {ToolsProfile|null} The selected tools profile, or null if there is none
 */
export function getSelectedToolsProfile() {
    const { profiles, selectedProfile } = power_user.tools;
    return profiles.find(profile => profile.id === selectedProfile) ?? null;
}

/**
 * What decides whether a tool may be used. Tools of one connection share their entry.
 * @typedef {object} ToolAccess
 * @property {string} entry Id of the entry in the list of tools
 * @property {string} tool Name of the tool in this entry
 * @property {string} state When the model gets it, one of TOOL_STATE
 * @property {string} rule How it may run, one of TOOL_RULE
 */

/**
 * Gets the access of a tool. What an extension adds works right away, like it always did.
 * What a connection offers comes from outside, so it is off until the user turns the connection on, and asks first.
 * While a tools profile is selected, everything it does not know is off.
 * @param {string} name Name of the tool
 * @param {import('./tool-calling.js').ToolConnection?} connection Connection the tool belongs to
 * @returns {ToolAccess} Access
 */
export function getToolAccess(name, connection = null) {
    const entry = connection?.id ?? `tool:${name}`;
    const tool = connection?.tool ?? name;
    if (name === FIND_TOOLS && !connection) {
        return { entry, tool, state: TOOL_STATE.ALWAYS, rule: TOOL_RULE.FREE };
    }
    const { states, rules } = power_user.tools;
    const profile = getSelectedToolsProfile();
    const defaultState = profile ? profile.states[entry] : connection ? TOOL_STATE.OFF : TOOL_STATE.ALWAYS;
    return {
        entry,
        tool,
        state: states[entry] ?? defaultState ?? TOOL_STATE.OFF,
        rule: rules[entry]?.[tool] ?? (connection ? TOOL_RULE.ASK : TOOL_RULE.FREE),
    };
}

/**
 * Gets all states that were set, also those of tools that are not there right now.
 * @returns {Record<string, string>} States by the id of the entry
 */
export function getToolStates() {
    return { ...power_user.tools.states };
}

/**
 * Changes when the model gets a tool or the tools of a connection.
 * @param {string} entry Id of the entry
 * @param {string} state One of TOOL_STATE
 */
export function setToolState(entry, state) {
    power_user.tools.states[entry] = state;
    onAccessChanged();
}

/**
 * Changes how a tool may run.
 * @param {string} entry Id of the entry
 * @param {string} tool Name of the tool in this entry
 * @param {string} rule One of TOOL_RULE
 */
export function setToolRule(entry, tool, rule) {
    power_user.tools.rules[entry] = { ...power_user.tools.rules[entry], [tool]: rule };
    onAccessChanged();
}

/**
 * Takes back what the user allowed for an entry if it is not the same anymore, for example because a connection
 * leads to another server. What is blocked stays blocked.
 * @param {string} entry Id of the entry
 * @param {string} version What identifies the current state of the entry
 */
export function checkPermissions(entry, version) {
    const { rules, versions } = power_user.tools;
    if (versions?.[entry] === version) {
        return;
    }
    power_user.tools.versions = { ...versions, [entry]: version };
    rules[entry] = Object.fromEntries(Object.entries(rules[entry] ?? {}).filter(([, rule]) => rule !== TOOL_RULE.FREE));
    onAccessChanged();
}

/**
 * Forgets everything that was set for an entry.
 * @param {string} entry Id of the entry
 */
export function forgetToolAccess(entry) {
    delete power_user.tools.states[entry];
    delete power_user.tools.rules[entry];
    delete power_user.tools.versions?.[entry];
    power_user.tools.profiles.forEach(profile => delete profile.states[entry]);
    onAccessChanged();
}

/**
 * Checks whether a tool may run now, and asks the user if needed.
 * @param {ToolAccess} access Access of the tool
 * @param {object} details What the user is asked about
 * @param {string} details.title Name of the tool for the user
 * @param {string} [details.source] Where the tool is from
 * @param {object} details.parameters What the model wants to call it with
 * @param {AbortSignal} signal Closes the question when the reply is stopped
 * @returns {Promise<boolean>} Whether the tool may run
 */
export async function isAllowedToRun(access, { title, source, parameters }, signal) {
    if (access.state === TOOL_STATE.OFF || access.rule === TOOL_RULE.BLOCKED) {
        return false;
    }
    if (access.rule === TOOL_RULE.FREE) {
        return true;
    }

    const content = document.createElement('div');
    content.classList.add('tool_question');
    const heading = document.createElement('h3');
    heading.textContent = t`Run "${title}"?`;
    const about = document.createElement('p');
    about.textContent = source ? t`The model wants to use this tool of ${source} with:` : t`The model wants to use this tool with:`;
    const input = document.createElement('pre');
    input.textContent = JSON.stringify(parameters ?? {}, null, 2);
    content.append(heading, about, input);

    const popup = new Popup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Run once`,
        cancelButton: t`Don't run`,
        customButtons: [{ text: t`Always allow`, result: ALWAYS_ALLOW }],
        leftAlign: true,
    });
    const close = () => popup.completeCancelled();
    signal.addEventListener('abort', close, { once: true });
    const answer = await popup.show();
    signal.removeEventListener('abort', close);
    signal.throwIfAborted();

    if (answer === ALWAYS_ALLOW) {
        setToolRule(access.entry, access.tool, TOOL_RULE.FREE);
    }
    return answer === ALWAYS_ALLOW || answer === POPUP_RESULT.AFFIRMATIVE;
}
