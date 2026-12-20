import { lodash } from '../lib.js';
import { getRequestHeaders } from '../script.js';
import { getConverter, uploadFileAttachment } from './chats.js';
import { t } from './i18n.js';
import { extension_settings } from './extensions.js';
import { getAppAddress, isForApps, isForModel, openNewApp } from './mcp-apps.js';
import { createMcpQuestion } from './mcp-questions.js';
import { checkPermissions, forgetToolAccess, getToolAccess, isAllowedToRun, setToolState, toolEvents, TOOL_STATE } from './tool-access.js';
import { ToolManager, ToolResult } from './tool-calling.js';
import { askUser } from './tool-questions.js';
import { saveBase64AsFile } from './utils.js';

/**
 * @typedef {object} McpConnection
 * @property {string} id Unique id
 * @property {string} name Name shown to the user
 * @property {string} target Identifies the server it leads to
 * @property {'http'|'stdio'} type Server with a web address, or program on the computer that runs SillyTavern
 * @property {string} [url] Address of the server
 * @property {{mode: 'auto'|'key'|'client', clientId?: string, scope?: string}} [auth] How SillyTavern logs in
 * @property {boolean} [hasKey] Whether a key is stored
 * @property {boolean} [hasClientSecret] Whether a client secret is stored
 * @property {boolean} [isSignedIn] Whether the user signed in with the browser
 * @property {string[]} [headers] Names of the stored additional headers
 * @property {string} [command] Program to start
 * @property {string[]} [args] Arguments of the program
 * @property {string} [cwd] Folder the program runs in
 * @property {string[]} [env] Names of the stored environment variables
 * @property {string} [extension] Extension that brings the connection
 */

/**
 * @typedef {object} McpStatus
 * @property {McpTool[]} tools Tools the server offered last
 * @property {(Error & {needsLogin?: boolean})|null} error Why the server cannot be used
 * @property {boolean} isLoading Whether the server is being asked for its tools
 * @property {boolean} hasFiles Whether the server has files that tools can link to
 * @property {string} icon Icon of the server as a data address, empty if there is none
 */

/**
 * @typedef {object} McpTool A tool as the server describes it.
 * @property {string} name Name of the tool
 * @property {string} [title] Name shown to the user
 * @property {string} [description] What the tool does
 * @property {object} inputSchema Parameters of the tool
 * @property {Record<string, any>} [_meta] More about the tool, for example the page that shows its results
 */

const MEDIA_FOLDER = 'mcp';
/** A tool result has at most this much text of a file that is no text, like a PDF. */
const MAX_FILE_TEXT_LENGTH = 20 * 1000;
/** Images and sounds that can be shown, with the extension of their files. */
const MEDIA_TYPES = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/ogg': 'ogg',
    'audio/flac': 'flac',
    'audio/aac': 'aac',
    'audio/mp4': 'm4a',
    'audio/webm': 'webm',
};
// Same name as in the page that the server shows after a sign-in
const SIGN_IN_CHANNEL = 'mcp-sign-in';
// What the model providers accept as the name of a tool.
const INVALID_TOOL_NAME_CHARACTERS = /[^a-zA-Z0-9_-]/g;
const MAX_TOOL_NAME_LENGTH = 64;

/** @type {McpConnection[]} */
let connections = [];
let canUseLocalPrograms = false;
let redirectUrl = '';

/** @type {Map<string, McpStatus>} */
const statuses = new Map();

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
        throw Object.assign(new Error(result.error || t`The MCP request failed.`), { needsLogin: !!result.needsLogin });
    }
    return result;
}

/**
 * Gets all connections of the user, without those of extensions that are turned off.
 * @returns {McpConnection[]} Connections
 */
export function getMcpConnections() {
    return connections.filter(({ extension }) => !extension || !extension_settings.disabledExtensions.includes(extension));
}

/**
 * Whether the user can add programs on the computer that runs SillyTavern.
 * @returns {boolean} Whether it is allowed
 */
export function areLocalProgramsAllowed() {
    return canUseLocalPrograms;
}

/**
 * Gets the address that login servers send the user back to. Some servers want to know it in advance.
 * @returns {string} Address
 */
export function getMcpRedirectUrl() {
    return redirectUrl;
}

/**
 * Gets what is known about the server of a connection.
 * @param {string} id Id of the connection
 * @returns {McpStatus} Status
 */
export function getMcpStatus(id) {
    return statuses.get(id) ?? { tools: [], error: null, isLoading: false, hasFiles: false, icon: '' };
}

/**
 * @param {string} id Id of the connection
 * @param {Partial<McpStatus>} changes What changed
 */
function updateStatus(id, changes) {
    statuses.set(id, { ...getMcpStatus(id), ...changes });
    toolEvents.dispatchEvent(new Event('change'));
}

/**
 * Replaces the known connections. What the user allowed for one counts only as long as it leads to the same server.
 * @param {McpConnection[]} list Connections
 */
function setConnections(list) {
    connections = list;
    connections.forEach(({ id, target }) => checkPermissions(id, target));
}

/**
 * Adds a connection and turns it on, or changes an existing one.
 * @param {object} details Connection, with its secret values if they change
 * @returns {Promise<McpConnection>} The saved connection. Its tools are not loaded yet.
 */
export async function saveMcpConnection(details) {
    const connection = await request('save', details);
    const isNew = !connections.some(x => x.id === connection.id);
    setConnections(isNew ? [...connections, connection] : connections.map(x => x.id === connection.id ? connection : x));
    isNew && setToolState(connection.id, TOOL_STATE.ALWAYS);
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
    statuses.delete(id);
    forgetToolAccess(id);
}

/**
 * Starts to sign in to a server.
 * @param {string} id Id of the connection
 * @returns {Promise<{url: string, needsAddress: boolean}>} Page for the user to open, and whether the user has to copy the address it ends at
 */
export async function startMcpSignIn(id) {
    return request('sign-in', { id });
}

/**
 * Finishes a sign-in whose last page could not be opened by the browser.
 * @param {string} address Address of that page
 */
export async function finishMcpSignIn(address) {
    const { id } = await request('sign-in/finish', { address });
    await loadSignedInConnection(id);
}

/**
 * Signs out of a server.
 * @param {string} id Id of the connection
 */
export async function signOutOfMcp(id) {
    const connection = await request('sign-out', { id });
    setConnections(connections.map(x => x.id === id ? connection : x));
    // Now the server asks for a login again, which is what the user wanted
    await refreshMcpTools(id).catch(() => { });
}

/**
 * Gets the tools of a connection after the user signed in.
 * @param {string} id Id of the connection
 */
async function loadSignedInConnection(id) {
    const { connections: current } = await request('list');
    setConnections(connections.map(x => x.id === id ? current.find(y => y.id === id) ?? x : x));
    await refreshMcpTools(id);
}

/**
 * Whether the model gets the tools of a connection.
 * @param {string} id Id of the connection
 * @returns {boolean} Whether the connection is on
 */
function isOn(id) {
    return getToolAccess('', { id, name: '', tool: '' }).state !== TOOL_STATE.OFF;
}

/**
 * Asks the server for its current tools and gives them to the model, if the connection is on.
 * Ends the session with the server if the connection is off.
 * @param {string} id Id of the connection
 */
export async function refreshMcpTools(id) {
    const connection = connections.find(x => x.id === id);
    if (!connection || !isOn(id)) {
        const wasUsed = statuses.delete(id);
        unregisterTools(id);
        toolEvents.dispatchEvent(new Event('change'));
        wasUsed && await request('disconnect', { id });
        return;
    }

    updateStatus(id, { isLoading: true, error: null });
    try {
        const { tools, hasFiles } = await request('tools', { id });
        // It may have been turned off, changed or removed while the server was answering
        if (connections.includes(connection) && isOn(id)) {
            unregisterTools(id);
            tools.filter(isForModel).forEach(tool => registerTool(connection, tool));
            updateStatus(id, { tools, hasFiles, isLoading: false });
            loadIcon(connection).catch(error => console.warn(`[MCP] No icon for ${connection.name}:`, error));
        }
    } catch (error) {
        if (connections.includes(connection) && isOn(id)) {
            unregisterTools(id);
            updateStatus(id, { tools: [], error, isLoading: false });
            throw error;
        }
    }
}

/**
 * Loads the icon of a connected server. The tools do not wait for it.
 * @param {McpConnection} connection The connection
 */
async function loadIcon(connection) {
    const { id } = connection;
    const { icon } = await request('icon', { id });
    if (connections.includes(connection) && statuses.has(id) && icon !== getMcpStatus(id).icon) {
        updateStatus(id, { icon });
    }
}

/**
 * @param {string} id Id of the connection
 */
function unregisterTools(id) {
    // Something else can have a tool with the same name by now, and that one stays
    ToolManager.tools.filter(tool => tool.connection?.id === id).forEach(tool => ToolManager.unregisterFunctionTool(tool.name));
}

/**
 * Registers a tool of a server like any other function tool.
 * @param {McpConnection} connection Connection the tool belongs to
 * @param {McpTool} tool The tool
 */
function registerTool(connection, tool) {
    const name = tool.name.replace(INVALID_TOOL_NAME_CHARACTERS, '_').slice(0, MAX_TOOL_NAME_LENGTH);
    ToolManager.registerFunctionTool({
        name,
        displayName: tool.title || tool.name,
        description: tool.description ?? '',
        parameters: tool.inputSchema,
        connection: { id: connection.id, name: connection.name, tool: tool.name, target: connection.target },
        action: async (args, { signal, askForm }) => {
            try {
                return await createToolResult(await callTool(connection, tool.name, args ?? {}, signal, askForm), tool, connection);
            } catch (error) {
                // Some servers only ask for a login once a tool is used. The drawer then offers to sign in.
                error.needsLogin && updateStatus(connection.id, { error });
                throw error;
            }
        },
    });
}

/**
 * Runs a tool on its server. Shows the questions that the server has for the user in the meantime.
 * @param {McpConnection} connection Connection the tool belongs to
 * @param {string} name Name of the tool
 * @param {object} args Arguments of the tool
 * @param {AbortSignal} signal Cancels the call
 * @param {import('./tool-calling.js').ToolCallContext['askForm']} askForm Asks the user
 * @returns {Promise<any>} Result of the server
 */
async function callTool(connection, name, args, signal, askForm) {
    // The user may have changed the connection while a question was open
    const { id, target } = getUsableConnection(connection.id, connection.target);
    let result = await request('call', { id, target, name, args }, signal);
    while (result.question) {
        const { callId, question } = result;
        let answer;
        try {
            answer = await askForm(createMcpQuestion(connection.name, question));
        } catch (error) {
            request('call/cancel', { callId }).catch(() => { });
            throw error;
        }
        result = await request('call/answer', { callId, ...answer }, signal);
    }
    return result;
}

/**
 * Whether a connection still leads to the same server.
 * @param {string} id Id of the connection
 * @param {string} target What identifies the server
 * @returns {boolean} Whether it does
 */
export function leadsTo(id, target) {
    return connections.some(x => x.id === id && x.target === target);
}

/**
 * Gets a connection that is on and still leads to the same server.
 * @param {string} id Id of the connection
 * @param {string} target What identifies the server
 * @returns {McpConnection} The connection
 */
export function getUsableConnection(id, target) {
    const connection = connections.find(x => x.id === id);
    if (!connection) {
        throw new Error(t`This connection no longer exists.`);
    }
    if (!leadsTo(id, target)) {
        throw new Error(t`"${connection.name}" now uses a different server.`);
    }
    if (!isOn(id)) {
        throw new Error(t`Turn on "${connection.name}" in the Tools menu first.`);
    }
    return connection;
}

/**
 * Reads something from a server.
 * @param {{connection: string, target: string}} server Id of the connection, and what identifies the server
 * @param {string} uri Address on the server
 * @param {AbortSignal} signal Cancels the request
 * @returns {Promise<{contents: {uri: string, mimeType?: string, text?: string, blob?: string, _meta?: Record<string, any>}[]}>} Content
 */
export async function readMcpResource({ connection, target }, uri, signal) {
    const { id } = getUsableConnection(connection, target);
    return request('resource', { id, target, uri }, signal);
}

/**
 * Runs a tool for an app, if the server offers it to apps and the user allows it.
 * @param {{connection: string, target: string}} server Id of the connection the app belongs to, and what identifies the server
 * @param {string} name Name of the tool
 * @param {object} args Arguments of the tool
 * @param {AbortSignal} signal Cancels the call
 * @returns {Promise<any>} Result of the server, or null if the user did not allow the call
 */
export async function callToolForApp({ connection: id, target }, name, args, signal) {
    const connection = getUsableConnection(id, target);
    const tool = getMcpStatus(id).tools.find(x => x.name === name);
    if (!tool || !isForApps(tool)) {
        throw new Error(`There is no tool "${name}" for apps.`);
    }
    const access = getToolAccess('', { id, name: connection.name, tool: name });
    const isAllowed = await isAllowedToRun(access, { title: tool.title || name, source: connection.name, parameters: args }, signal);
    return isAllowed ? callTool(connection, name, args, signal, question => askUser(question, signal)) : null;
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
 * @param {McpConnection} connection Connection the tool belongs to
 * @returns {Promise<ToolResult>} Tool result
 */
async function createToolResult(result, tool, connection) {
    const { content = [], structuredContent, isError = false } = result;
    const { texts, blocks } = await convertContent(content, tool.title || tool.name, MAX_FILE_TEXT_LENGTH);
    const links = content.filter(item => item.type === 'resource_link' && item.uri).map(({ uri, title, name }) => (
        { connection: connection.id, target: connection.target, uri: String(uri), name: String(title || name || getFileName(String(uri))) }));
    // Servers should repeat it as text. Many do, others only write a short summary. With an app it is data for the page.
    const isForPage = getAppAddress(tool) && texts.length;
    if (structuredContent && !isForPage && !texts.some(text => isSameJson(text, structuredContent))) {
        texts.push(JSON.stringify(structuredContent));
    }
    if (getAppAddress(tool) && !isError) {
        blocks.push(openNewApp(connection, tool, result));
    }
    return new ToolResult(texts.join('\n\n'), { blocks, isError, links });
}

/**
 * Turns content of a server into text for the model and blocks for the user.
 * @param {any[]} content Content as it is in the result of a tool
 * @param {string} title Title for images and sounds
 * @param {number} [maxFileText] How much text of a file that is no text, like a PDF, the model gets
 * @returns {Promise<{texts: string[], blocks: import('./tool-calling.js').ToolResultBlock[]}>} Texts and blocks
 */
async function convertContent(content, title, maxFileText = Infinity) {
    const texts = [];
    const blocks = [];
    for (const item of content) {
        if (item.type === 'text') {
            texts.push(item.text);
        } else if (item.type === 'image' || item.type === 'audio') {
            const url = await saveMedia(item);
            url && blocks.push({ type: item.type, url, title });
            const isImage = item.type === 'image';
            texts.push(url ? `[${isImage ? 'An image' : 'A sound'}, shown to the user.]` : `[${isImage ? 'An image' : 'A sound'} that cannot be shown.]`);
        } else if (item.type === 'resource' && typeof item.resource?.text === 'string') {
            texts.push(item.resource.text);
        } else if (item.type === 'resource' && item.resource?.blob) {
            const { uri, mimeType, blob } = item.resource;
            const name = getFileName(String(uri));
            const url = await saveFile(blob);
            url && blocks.push({ type: 'file', url, name, size: getBase64Size(blob) });
            const about = `The file "${name}" (${mimeType || 'unknown type'}), ${url ? 'which the user can download' : 'which could not be saved'}.`;
            const text = await readFileText(blob, name, mimeType);
            if (!text) {
                texts.push(`[${about} You cannot see what is in it.]`);
            } else {
                texts.push(`[${about} This is its text:]`, text.slice(0, maxFileText));
                text.length > maxFileText && texts.push(`[This is not all. The text has ${text.length} characters.]`);
            }
        } else if (item.type === 'resource_link') {
            const type = item.mimeType ? ` (${item.mimeType})` : '';
            texts.push([`[Linked file] ${item.title || item.name}${type}: ${item.uri}`, item.description].filter(Boolean).join('\n'));
        } else {
            texts.push(`[Content of the type "${item.type}" that cannot be shown.]`);
        }
    }
    return { texts, blocks };
}

/**
 * Reads a file that a tool result links to.
 * @param {import('./mcp-files.js').LinkedFile} link The link
 * @param {AbortSignal} signal Cancels the request
 * @returns {Promise<{text: string, blocks: import('./tool-calling.js').ToolResultBlock[]}>} Text for the model and blocks for the user
 */
export async function readLinkedFile(link, signal) {
    const { contents } = await readMcpResource(link, link.uri, signal);
    const items = contents.map(resource => {
        const { blob, mimeType } = resource;
        const isMedia = blob && getMediaExtension(mimeType);
        return isMedia ? { type: mimeType.split('/')[0].toLowerCase(), data: blob, mimeType } : { type: 'resource', resource };
    });
    const { texts, blocks } = await convertContent(items, link.name);
    return { text: texts.join('\n\n'), blocks };
}

const getMediaExtension = mimeType => MEDIA_TYPES[String(mimeType).split(';')[0].trim().toLowerCase()];

const getUniqueFileName = () => `${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

/**
 * Saves an image or a sound of a tool result with the images of the user, so that the chat only has to keep a link.
 * @param {{data: string, mimeType: string}} media What the server sent
 * @returns {Promise<string>} Address, empty if it could not be saved
 */
async function saveMedia({ data, mimeType }) {
    const extension = getMediaExtension(mimeType);
    if (!extension) {
        return '';
    }
    try {
        return await saveBase64AsFile(data, MEDIA_FOLDER, getUniqueFileName(), extension);
    } catch (error) {
        console.error('[MCP] Could not save what a tool returned:', error);
        return '';
    }
}

/**
 * Saves a file of a tool result with the files of the user.
 * Its real name is only used for the download, because not every kind of file can be uploaded.
 * @param {string} data Content as base64
 * @returns {Promise<string>} Address, empty if it could not be saved
 */
async function saveFile(data) {
    return await uploadFileAttachment(`mcp_${getUniqueFileName()}.bin`, data) ?? '';
}

/**
 * Gets the text of a file that a server sent as data.
 * @param {string} data Content as base64
 * @param {string} name Name of the file
 * @param {string} [mimeType] Type of the file
 * @returns {Promise<string>} Text, empty if there is none
 */
async function readFileText(data, name, mimeType = '') {
    const type = mimeType.split(';')[0].trim().toLowerCase();
    const converter = getConverter(type);
    try {
        const bytes = await (await fetch(`data:application/octet-stream;base64,${data}`)).arrayBuffer();
        if (converter && !type.startsWith('text/')) {
            return await converter(new File([bytes], name, { type }));
        }
        // Servers also send text like this, often without its type
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return text.includes('\0') ? '' : text;
    } catch (error) {
        console.debug(`[MCP] No text in ${name}:`, error);
        return '';
    }
}

/**
 * @param {string} uri Address on the server, of any kind
 * @returns {string} Name of the file
 */
function getFileName(uri) {
    const name = uri.split(/[?#]/)[0].split('/').pop() || 'file';
    try {
        return decodeURIComponent(name);
    } catch {
        return name;
    }
}

const getBase64Size = data => Math.floor(data.replace(/=+$/, '').length * 3 / 4);

/**
 * @param {McpConnection} connection Connection with the problem
 * @param {Error} error The problem
 */
export function showConnectionError(connection, error) {
    console.error(`[MCP] ${connection.name}:`, error);
    toastr.error(error.message, connection.name);
}

/**
 * Loads the connections of the user and gets the tools of those that are on.
 * A server that cannot be reached does not hold up anything else.
 */
export async function initMcp() {
    try {
        const result = await request('list');
        ({ redirectUrl, localPrograms: canUseLocalPrograms } = result);
        setConnections(result.connections);
        toolEvents.dispatchEvent(new Event('change'));
    } catch (error) {
        console.error('[MCP] Could not load the connections:', error);
        return;
    }
    const showError = id => error => showConnectionError(connections.find(x => x.id === id), error);
    new BroadcastChannel(SIGN_IN_CHANNEL).addEventListener('message', ({ data: id }) => loadSignedInConnection(id).catch(showError(id)));
    getMcpConnections().forEach(({ id }) => refreshMcpTools(id).catch(showError(id)));
}
