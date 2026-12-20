import { saveSettingsDebounced } from '../script.js';
import { t } from './i18n.js';
import { power_user } from './power-user.js';
import { askUser } from './tool-questions.js';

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

/** Name of the tool that reads the files that MCP servers link to. It is not listed, because every connection has an own permission for it. */
export const READ_LINKED_FILE = 'read_linked_file';

/** Stands for the linked files among the tools of a connection. No tool can have this name. */
export const LINKED_FILES = '(linked files)';

/** Names of the tools with which the model uses skills. They are not listed either, because they follow from the states of the skills. */
export const SKILL_TOOLS = {
    LOAD: 'load_skill',
    READ: 'read_skill_file',
    RUN: 'run_skill_script',
};

/**
 * Whether a tool follows from the states of others, so that the user cannot change it.
 * @param {string} name Name of the tool
 * @returns {boolean} Whether it does
 */
export const isInternalTool = name => [FIND_TOOLS, READ_LINKED_FILE, ...Object.values(SKILL_TOOLS)].includes(name);

/** Name of the tool with which the model asks the user something. It changes how the model replies, so it is off until the user turns it on. */
export const ASK_USER = 'ask_user';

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
 * Gets the access of a tool in an entry. While a tools profile is selected, everything it does not know is off.
 * @param {string} entry Id of the entry
 * @param {string} tool Name of the tool in this entry
 * @param {boolean} isOn Whether the entry is on as long as the user did not change it
 * @param {string} defaultRule How the tool may run as long as the user did not change it, one of TOOL_RULE
 * @returns {ToolAccess} Access
 */
function getAccess(entry, tool, isOn, defaultRule) {
    const { states, rules } = power_user.tools;
    const profile = getSelectedToolsProfile();
    const defaultState = profile ? profile.states[entry] : isOn ? TOOL_STATE.ALWAYS : TOOL_STATE.OFF;
    return { entry, tool, state: states[entry] ?? defaultState ?? TOOL_STATE.OFF, rule: rules[entry]?.[tool] ?? defaultRule };
}

/**
 * Gets the access of a skill, or of something it can run. Skills of extensions and in local folders are on right away.
 * One that was added from outside has a source. It is turned on when the user allows it.
 * @param {{id: string, source?: object}} skill The skill
 * @param {'scripts'|'code'} [tool] What it can run: its own scripts, or code the model writes for it
 * @returns {ToolAccess} Access
 */
export function getSkillAccess({ id, source }, tool = 'scripts') {
    return getAccess(`skill:${id}`, tool, !source, TOOL_RULE.ASK);
}

/**
 * Gets the access of a tool. What an extension adds works right away, like it always did.
 * What a connection offers comes from outside, so it is off until the user turns the connection on, and asks first.
 * @param {string} name Name of the tool
 * @param {import('./tool-calling.js').ToolConnection?} connection Connection the tool belongs to
 * @returns {ToolAccess} Access
 */
export function getToolAccess(name, connection = null) {
    const entry = connection?.id ?? `tool:${name}`;
    const tool = connection?.tool ?? name;
    if (!connection && isInternalTool(name)) {
        return { entry, tool, state: TOOL_STATE.ALWAYS, rule: TOOL_RULE.FREE };
    }
    return getAccess(entry, tool, !connection && name !== ASK_USER, connection ? TOOL_RULE.ASK : TOOL_RULE.FREE);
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
 * Changes how tools may run.
 * @param {string} entry Id of the entry
 * @param {string[]} tools Names of the tools in this entry
 * @param {string} rule One of TOOL_RULE
 */
export function setToolRules(entry, tools, rule) {
    power_user.tools.rules[entry] = { ...power_user.tools.rules[entry], ...Object.fromEntries(tools.map(tool => [tool, rule])) };
    onAccessChanged();
}

/**
 * Changes how a single tool may run.
 * @param {string} entry Id of the entry
 * @param {string} tool Name of the tool in this entry
 * @param {string} rule One of TOOL_RULE
 */
export function setToolRule(entry, tool, rule) {
    setToolRules(entry, [tool], rule);
}

/**
 * Gets whether the pages of a connection may load from other websites.
 * @param {string} connection Id of the connection
 * @returns {string} One of TOOL_RULE. With "ask", the user is asked once for every website, see getWebsiteAnswers().
 */
export function getPageRule(connection) {
    return power_user.tools.pageRules?.[connection] ?? TOOL_RULE.ASK;
}

/**
 * Changes whether the pages of a connection may load from other websites, and forgets the answers of the user.
 * @param {string} connection Id of the connection
 * @param {string} rule One of TOOL_RULE
 */
export function setPageRule(connection, rule) {
    power_user.tools.pageRules = { ...power_user.tools.pageRules, [connection]: rule };
    delete power_user.tools.websites?.[connection];
    onAccessChanged();
}

/**
 * Gets what the user answered for the websites that the pages of a connection want to load from.
 * @param {string} connection Id of the connection
 * @returns {Record<string, boolean>} Whether a website is allowed
 */
export function getWebsiteAnswers(connection) {
    return { ...power_user.tools.websites?.[connection] };
}

/**
 * Remembers what the user answered for websites.
 * @param {string} connection Id of the connection
 * @param {string[]} websites The websites
 * @param {boolean} isAllowed Whether the pages may load from them
 */
export function setWebsiteAnswers(connection, websites, isAllowed) {
    const answers = { ...getWebsiteAnswers(connection), ...Object.fromEntries(websites.map(website => [website, isAllowed])) };
    power_user.tools.websites = { ...power_user.tools.websites, [connection]: answers };
    onAccessChanged();
}

/**
 * Takes back what the user allowed for an entry if it is not the same anymore, for example because a connection
 * leads to another server or the files of a skill changed. What is blocked stays blocked.
 * @param {string} entry Id of the entry
 * @param {string} version What identifies the current state of the entry
 */
export function checkPermissions(entry, version) {
    const { rules, pageRules, websites, versions } = power_user.tools;
    if (versions?.[entry] === version) {
        return;
    }
    power_user.tools.versions = { ...versions, [entry]: version };
    rules[entry] = Object.fromEntries(Object.entries(rules[entry] ?? {}).filter(([, rule]) => rule !== TOOL_RULE.FREE));
    if (pageRules?.[entry] === TOOL_RULE.FREE) {
        delete pageRules[entry];
    }
    delete websites?.[entry];
    onAccessChanged();
}

/**
 * Forgets everything that was set for an entry.
 * @param {string} entry Id of the entry
 */
export function forgetToolAccess(entry) {
    delete power_user.tools.states[entry];
    delete power_user.tools.rules[entry];
    delete power_user.tools.pageRules?.[entry];
    delete power_user.tools.websites?.[entry];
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
 * @param {object} [details.parameters] What the model wants to call it with
 * @param {import('./tool-questions.js').QuestionDetail[]} [details.parts] The same in parts with a title, if it is easier to read like that
 * @param {AbortSignal} signal Closes the question when the reply is stopped
 * @returns {Promise<boolean>} Whether the tool may run
 */
export async function isAllowedToRun(access, { title, source, parameters, parts }, signal) {
    if (access.state === TOOL_STATE.OFF || access.rule === TOOL_RULE.BLOCKED) {
        return false;
    }
    if (access.rule === TOOL_RULE.FREE) {
        return true;
    }

    const { action, content } = await askUser({
        message: t`Run "${title}"?`,
        source,
        details: parts ?? (Object.keys(parameters ?? {}).length ? JSON.stringify(parameters, null, 2) : ''),
        skipLabel: t`Don't run`,
        actions: [{ value: 'always', label: t`Always allow` }, { value: 'once', label: t`Run once` }],
    }, signal);
    if (content?.action === 'always') {
        setToolRule(access.entry, access.tool, TOOL_RULE.FREE);
    }
    return action === 'accept';
}
