import { lodash } from '../lib.js';
import { getRequestHeaders, saveSettingsDebounced } from '../script.js';
import { t } from './i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { power_user } from './power-user.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { enumTypes, SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { ToolManager, ToolResult } from './tool-calling.js';
import { saveBase64AsFile } from './utils.js';

/**
 * @typedef {object} McpConnection
 * @property {string} id Unique id
 * @property {string} name Name shown to the user
 * @property {string} target Identifies the server it leads to
 * @property {'http'|'stdio'} type Server with a web address, or program on the computer that runs SillyTavern
 */

/**
 * @typedef {object} McpTool A tool as the server describes it.
 * @property {string} name Name of the tool
 * @property {string} [title] Name shown to the user
 * @property {string} [description] What the tool does
 * @property {object} inputSchema Parameters of the tool
 */

/** When the tools of a connection are given to the model. */
export const MCP_STATE = {
    ALWAYS: 'always',
    OFF: 'off',
};

/** How a tool may run. */
export const MCP_RULE = {
    FREE: 'free',
    ASK: 'ask',
    BLOCKED: 'blocked',
};

const ALWAYS_ALLOW = POPUP_RESULT.CUSTOM1;
const IMAGE_FOLDER = 'mcp';
// What the model providers accept as the name of a tool.
const INVALID_TOOL_NAME_CHARACTERS = /[^a-zA-Z0-9_-]/g;
const MAX_TOOL_NAME_LENGTH = 64;

/** @type {McpConnection[]} */
let connections = [];

/**
 * Names under which the tools of the connections are registered.
 * @type {Map<string, string[]>}
 */
const registeredTools = new Map();

/**
 * Sends a request to the MCP part of the server.
 * @param {string} route Route
 * @param {object} [body] Request body
 * @param {AbortSignal} [signal] Cancels the request
 * @returns {Promise<any>} Answer
 */
async function request(route, body = {}, signal = undefined) {
    const response = await fetch(`/api/mcp/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body), signal });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || t`The MCP request failed.`);
    }
    return result;
}

/**
 * Gets all connections of the user.
 * @returns {McpConnection[]} Connections
 */
export function getMcpConnections() {
    return [...connections];
}

/**
 * Gets when the tools of a connection are given to the model.
 * @param {string} id Id of the connection
 * @returns {string} One of MCP_STATE
 */
export function getMcpState(id) {
    return power_user.mcp.states[id] ?? MCP_STATE.OFF;
}

/**
 * Gets how a tool may run. A tool the user has not decided about yet asks first.
 * @param {string} id Id of the connection
 * @param {string} tool Name of the tool on the server
 * @returns {string} One of MCP_RULE
 */
export function getMcpRule(id, tool) {
    return power_user.mcp.rules[id]?.[tool] ?? MCP_RULE.ASK;
}

/**
 * Changes how a tool may run.
 * @param {string} id Id of the connection
 * @param {string} tool Name of the tool on the server
 * @param {string} rule One of MCP_RULE
 */
export function setMcpRule(id, tool, rule) {
    power_user.mcp.rules[id] = { ...power_user.mcp.rules[id], [tool]: rule };
    saveSettingsDebounced();
}

/**
 * Turns the tools of a connection on or off.
 * @param {string} id Id of the connection
 * @param {string} state One of MCP_STATE
 * @returns {Promise<void>} Resolves when the tools are ready, rejects when the server cannot be used
 */
export async function setMcpState(id, state) {
    power_user.mcp.states[id] = state;
    saveSettingsDebounced();
    await refreshMcpTools(id);
}

/**
 * Adds a connection and turns it on, or changes an existing one.
 * @param {object} details Connection, with the key or environment variables if they change
 * @returns {Promise<McpConnection>} The saved connection. Its tools are not loaded yet.
 */
export async function saveMcpConnection(details) {
    const connection = await request('save', details);
    const index = connections.findIndex(x => x.id === connection.id);
    if (index === -1) {
        connections.push(connection);
        power_user.mcp.states[connection.id] = MCP_STATE.ALWAYS;
        saveSettingsDebounced();
    } else {
        connections[index] = connection;
    }
    return connection;
}

/**
 * Removes a connection and everything that was set for it.
 * @param {string} id Id of the connection
 */
export async function deleteMcpConnection(id) {
    await request('delete', { id });
    unregisterTools(id);
    connections = connections.filter(x => x.id !== id);
    delete power_user.mcp.states[id];
    delete power_user.mcp.rules[id];
    saveSettingsDebounced();
}

/**
 * Asks the server for its current tools and gives them to the model, if the connection is on.
 * @param {string} id Id of the connection
 */
export async function refreshMcpTools(id) {
    const connection = connections.find(x => x.id === id);
    if (!connection || getMcpState(id) === MCP_STATE.OFF) {
        unregisterTools(id);
        return;
    }

    const { tools } = await request('tools', { id });
    // It may have been turned off or removed while the server was answering
    unregisterTools(id);
    if (connections.includes(connection) && getMcpState(id) !== MCP_STATE.OFF) {
        registeredTools.set(id, tools.map(tool => registerTool(connection, tool)));
    }
}

/**
 * @param {string} id Id of the connection
 */
function unregisterTools(id) {
    registeredTools.get(id)?.forEach(name => ToolManager.unregisterFunctionTool(name));
    registeredTools.delete(id);
}

/**
 * Registers a tool of a server like any other function tool.
 * @param {McpConnection} connection Connection the tool belongs to
 * @param {McpTool} tool The tool
 * @returns {string} Name the tool is registered under
 */
function registerTool(connection, tool) {
    const name = tool.name.replace(INVALID_TOOL_NAME_CHARACTERS, '_').slice(0, MAX_TOOL_NAME_LENGTH);
    ToolManager.registerFunctionTool({
        name,
        displayName: tool.title || tool.name,
        description: tool.description ?? '',
        parameters: tool.inputSchema,
        shouldRegister: () => getMcpRule(connection.id, tool.name) !== MCP_RULE.BLOCKED,
        action: async (args, { signal }) => {
            if (!await isAllowedToRun(connection, tool, args, signal)) {
                return new ToolResult('The user did not allow this tool to run. It was not run.', { isError: true });
            }
            const result = await request('call', { id: connection.id, target: connection.target, name: tool.name, args: args ?? {} }, signal);
            return createToolResult(result, tool);
        },
    });
    return name;
}

/**
 * Checks the rule of a tool and asks the user if needed.
 * @param {McpConnection} connection Connection the tool belongs to
 * @param {McpTool} tool The tool
 * @param {object} args Arguments the model chose
 * @param {AbortSignal} signal Closes the question when the reply is stopped
 * @returns {Promise<boolean>} Whether the tool may run
 */
async function isAllowedToRun(connection, tool, args, signal) {
    const rule = getMcpRule(connection.id, tool.name);
    if (rule !== MCP_RULE.ASK) {
        return rule === MCP_RULE.FREE;
    }

    const content = document.createElement('div');
    content.classList.add('mcp_question');
    const title = document.createElement('h3');
    title.textContent = t`Run "${tool.title || tool.name}"?`;
    const source = document.createElement('p');
    source.textContent = t`The model wants to use this tool of ${connection.name} with:`;
    const input = document.createElement('pre');
    input.textContent = JSON.stringify(args ?? {}, null, 2);
    content.append(title, source, input);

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
        setMcpRule(connection.id, tool.name, MCP_RULE.FREE);
    }
    return answer === ALWAYS_ALLOW || answer === POPUP_RESULT.AFFIRMATIVE;
}

/**
 * @param {string} text Text that may be JSON
 * @param {object} value Value to compare it with
 * @returns {boolean} Whether the text says the same
 */
function isSameJson(text, value) {
    try {
        return lodash.isEqual(JSON.parse(text), value);
    } catch {
        return false;
    }
}

/**
 * Turns the result of a server into text for the model and blocks for the user.
 * @param {{content?: any[], structuredContent?: object, isError?: boolean}} result Result of the server
 * @param {McpTool} tool The tool
 * @returns {Promise<ToolResult>} Tool result
 */
async function createToolResult({ content = [], structuredContent, isError = false }, tool) {
    const texts = [];
    const blocks = [];
    for (const item of content) {
        if (item.type === 'text') {
            texts.push(item.text);
        } else if (item.type === 'image') {
            const url = await saveImage(item);
            url && blocks.push({ type: 'image', url, title: tool.title || tool.name });
            texts.push(url ? '[An image, shown to the user.]' : '[An image that cannot be shown.]');
        } else if (item.type === 'resource' && typeof item.resource?.text === 'string') {
            texts.push(item.resource.text);
        } else if (item.type === 'resource_link') {
            texts.push(`${item.title || item.name}: ${item.uri}`);
        } else {
            texts.push(`[Content of the type "${item.type}" that cannot be shown.]`);
        }
    }
    // Servers should repeat it as text. Many do, others only write a short summary.
    if (structuredContent && !texts.some(text => isSameJson(text, structuredContent))) {
        texts.push(JSON.stringify(structuredContent));
    }
    return new ToolResult(texts.join('\n\n'), { blocks, isError });
}

/**
 * Saves an image of a tool result with the images of the user, so that the chat only has to keep a link.
 * @param {{data: string, mimeType: string}} image Image of the server
 * @returns {Promise<string>} Address of the image, empty if it could not be saved
 */
async function saveImage({ data, mimeType }) {
    const format = /^image\/(png|jpeg|webp|gif|bmp|avif)$/.exec(mimeType)?.[1];
    if (!format) {
        return '';
    }
    try {
        return await saveBase64AsFile(data, IMAGE_FOLDER, `${Date.now()}_${crypto.randomUUID().slice(0, 8)}`, format === 'jpeg' ? 'jpg' : format);
    } catch (error) {
        console.error('[MCP] Could not save an image of a tool:', error);
        return '';
    }
}

/**
 * Finds a connection by its name or id.
 * @param {string} text Name or id
 * @returns {McpConnection|undefined} The connection
 */
function findConnection(text) {
    const search = text.trim().toLowerCase();
    return connections.find(x => x.id === search) ?? connections.find(x => x.name.toLowerCase() === search);
}

function registerSlashCommands() {
    const connectionEnumProvider = () => connections.map(x => new SlashCommandEnumValue(x.name, getMcpState(x.id), enumTypes.enum, enumIcons.server));
    const states = Object.values(MCP_STATE);

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'mcp-state',
        returns: t`the state of the connection, always or off`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'state',
                description: t`when the model gets the tools of the connection`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumList: states,
                forceEnum: true,
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`name of the connection`,
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
                enumProvider: connectionEnumProvider,
                forceEnum: true,
            }),
        ],
        helpString: `
            <div>${t`Gets or sets when the model gets the tools of an MCP connection.`}</div>
            <div>
                <strong>${t`Example:`}</strong>
                <ul><li><pre><code class="language-stscript">/mcp-state state=off Story notes</code></pre></li></ul>
            </div>
        `,
        callback: async (args, value) => {
            const connection = findConnection(String(value));
            if (!connection) {
                toastr.warning(t`There is no MCP connection with the name "${value}".`);
                return '';
            }
            if (args.state !== undefined) {
                const state = String(args.state).toLowerCase();
                if (!states.includes(state)) {
                    toastr.warning(t`The state must be one of: ${states.join(', ')}.`);
                    return '';
                }
                await setMcpState(connection.id, state).catch(error => showConnectionError(connection, error));
            }
            return getMcpState(connection.id);
        },
    }));
}

/**
 * @param {McpConnection} connection Connection with the problem
 * @param {Error} error The problem
 */
function showConnectionError(connection, error) {
    console.error(`[MCP] ${connection.name}:`, error);
    toastr.error(error.message, connection.name);
}

/**
 * Loads the connections of the user and gets the tools of those that are on.
 * A server that cannot be reached does not hold up anything else.
 */
export async function initMcp() {
    registerSlashCommands();
    try {
        ({ connections } = await request('list'));
    } catch (error) {
        console.error('[MCP] Could not load the connections:', error);
        return;
    }
    connections.forEach(connection => refreshMcpTools(connection.id).catch(error => showConnectionError(connection, error)));
}
