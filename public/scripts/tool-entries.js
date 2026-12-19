import { t } from './i18n.js';
import { isForModel } from './mcp-apps.js';
import { getMcpConnections, getMcpStatus, refreshMcpTools, showConnectionError } from './mcp.js';
import { getSkillRows, getSkills } from './skills.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { enumTypes, SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { getSkillAccess, getToolAccess, isInternalTool, setToolState, TOOL_STATE } from './tool-access.js';
import { ToolManager } from './tool-calling.js';

/**
 * @typedef {object} ToolRow A single tool of an entry.
 * @property {string} tool Name of the tool in its entry
 * @property {string} title Name shown to the user
 * @property {string} about What the tool does
 * @property {string} rule One of TOOL_RULE
 */

/**
 * @typedef {object} ToolEntry What can be turned on or off: a connection with all its tools, a skill, or a tool of an extension.
 * @property {string} id Id of the entry
 * @property {string} title Name shown to the user
 * @property {string} icon Font Awesome icon name
 * @property {string} [image] Address of an own icon, used instead
 * @property {string} state One of TOOL_STATE
 * @property {ToolRow[]} tools Tools of the entry
 * @property {import('./mcp.js').McpConnection} [connection] The connection
 * @property {import('./skills.js').Skill} [skill] The skill
 * @property {import('./utils.js').ExtensionSource?} [extension] The extension that brings it
 */

/**
 * @param {string} [extension] Extension with its folder, for example "third-party/Harbour"
 * @returns {import('./utils.js').ExtensionSource?} The extension, or null if there is none
 */
function getSource(extension) {
    const name = extension?.split('/').pop();
    return name ? { name, isThirdParty: name !== extension } : null;
}

/**
 * Gets everything that can be turned on or off.
 * @returns {ToolEntry[]} Connections first, then skills, then the tools of extensions
 */
export function getToolEntries() {
    const connections = getMcpConnections().map(connection => {
        const getAccess = tool => getToolAccess('', { id: connection.id, name: connection.name, tool });
        return {
            id: connection.id,
            title: connection.name,
            icon: connection.type === 'stdio' ? 'fa-terminal' : 'fa-globe',
            image: getMcpStatus(connection.id).icon,
            state: getAccess('').state,
            tools: getMcpStatus(connection.id).tools.map(tool => ({
                tool: tool.name,
                title: tool.title || tool.name,
                about: [isForModel(tool) ? '' : t`Only for the pages of this server.`, tool.description].filter(Boolean).join(' '),
                rule: getAccess(tool.name).rule,
            })),
            connection,
            extension: getSource(connection.extension),
        };
    });
    const skills = getSkills().map(skill => {
        const { entry, state } = getSkillAccess(skill);
        return { id: entry, title: skill.name, icon: 'fa-book', state, tools: getSkillRows(skill), skill, extension: getSource(skill.extension) };
    });
    const tools = ToolManager.tools.filter(tool => !tool.connection && !isInternalTool(tool.name)).map(tool => {
        const { entry, state, rule } = tool.access;
        const title = tool.displayName || tool.name;
        return { id: entry, title, icon: 'fa-wrench', state, extension: tool.extension, tools: [{ tool: tool.name, title, about: tool.description ?? '', rule }] };
    });
    return [...connections, ...skills, ...tools];
}

/**
 * Changes when the model gets the tools of an entry.
 * @param {ToolEntry} entry The entry
 * @param {string} state One of TOOL_STATE
 */
export async function changeToolState(entry, state) {
    setToolState(entry.id, state);
    if (entry.connection) {
        await refreshMcpTools(entry.id).catch(error => showConnectionError(entry.connection, error));
    }
}

/** Registers the command that turns tools on and off. */
export function registerToolStateCommand() {
    const states = Object.values(TOOL_STATE);
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'tools-state',
        returns: t`the state: always, demand or off`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'state',
                description: t`when the model gets the tools`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumList: states,
                forceEnum: true,
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`name of an MCP connection, a skill or a tool of an extension`,
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
                enumProvider: () => getToolEntries().map(entry => new SlashCommandEnumValue(entry.title, entry.state, enumTypes.enum, entry.connection ? enumIcons.server : entry.skill ? enumIcons.file : enumIcons.closure)),
                forceEnum: true,
            }),
        ],
        helpString: `
            <div>${t`Gets or sets when the model gets a tool, a skill, or all tools of an MCP connection. With "demand", it has to look them up first, which keeps the prompt short.`}</div>
            <div>
                <strong>${t`Example:`}</strong>
                <ul><li><pre><code class="language-stscript">/tools-state state=off Story notes</code></pre></li></ul>
            </div>
        `,
        callback: async (args, value) => {
            const name = String(value).trim().toLowerCase();
            const entry = getToolEntries().find(x => x.title.toLowerCase() === name || (!x.connection && !x.skill && x.tools[0].tool.toLowerCase() === name));
            if (!entry) {
                toastr.warning(t`There is no connection, skill or tool with the name "${value}".`);
                return '';
            }
            if (args.state === undefined) {
                return entry.state;
            }
            const state = String(args.state).toLowerCase();
            if (!states.includes(state)) {
                toastr.warning(t`The state must be one of: ${states.join(', ')}.`);
                return '';
            }
            await changeToolState(entry, state);
            return state;
        },
    }));
}
