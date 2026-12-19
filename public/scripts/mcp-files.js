import { chat } from '../script.js';
import { t } from './i18n.js';
import { getMcpConnections, readLinkedFile } from './mcp.js';
import { getToolAccess, isAllowedToRun, LINKED_FILES, READ_LINKED_FILE, TOOL_RULE, TOOL_STATE } from './tool-access.js';
import { ToolManager, ToolResult } from './tool-calling.js';

/**
 * @typedef {object} LinkedFile A file that a tool result only links to, as it is saved in the chat.
 * @property {string} connection Id of the connection
 * @property {string} target Identifies the server that sent the link. The file is only read from this server.
 * @property {string} uri Address on the server
 * @property {string} name Name shown to the user
 */

const PART_LENGTH = 20 * 1000;

/**
 * The file that was read last, for its other parts.
 * @type {{file: LinkedFile, text: string}|null}
 */
let lastRead = null;

const isSameFile = (a, b) => ['connection', 'target', 'uri'].every(key => a[key] === b[key]);

/**
 * Finds the connection of a link and whether its files may be read.
 * @param {LinkedFile} file The file
 * @returns {{name: string, access: import('./tool-access.js').ToolAccess}|null} The connection, or null if the file cannot be read
 */
function getSource({ connection: id, target }) {
    const connection = getMcpConnections().find(x => x.id === id && x.target === target);
    if (!connection) {
        return null;
    }
    const access = getToolAccess('', { id, name: connection.name, tool: LINKED_FILES, target });
    return access.state === TOOL_STATE.OFF || access.rule === TOOL_RULE.BLOCKED ? null : { name: connection.name, access };
}

/**
 * Gets the files that the tool calls in the chat link to.
 * @returns {LinkedFile[]} Files that can be read, the newest first
 */
function getLinkedFiles() {
    const getList = value => Array.isArray(value) ? value : [];
    return chat.flatMap(({ extra }) => [...getList(extra?.tool_invocations), ...getList(extra?.swipe_tool_calls).flatMap(call => getList(call?.tool_invocations))])
        .flatMap(invocation => getList(invocation?.links))
        .filter(getSource)
        .reverse();
}

async function runReadTool({ uri, start }, { signal }) {
    const files = getLinkedFiles();
    const file = files.find(x => x.uri === String(uri ?? '').trim());
    if (!file) {
        throw new Error(`No tool result links to "${uri}". These files can be read: ${[...new Set(files.map(x => x.uri))].join(', ') || 'none'}`);
    }

    const from = Math.max(Number(start) || 0, 0);
    /** @type {import('./tool-calling.js').ToolResultBlock[]} */
    let blocks = [];
    // The user is asked once for a file, not for each of its parts
    if (!from || !lastRead || !isSameFile(lastRead.file, file)) {
        const { name, access } = getSource(file);
        const parts = [{ title: t`File`, text: file.name }, { title: t`Address`, text: file.uri }];
        if (!await isAllowedToRun(access, { title: t`Read a linked file`, source: name, parts }, signal)) {
            return new ToolResult('The user did not allow this. The file was not read.', { isError: true });
        }
        const result = await readLinkedFile(file, signal);
        blocks = result.blocks;
        lastRead = { file, text: result.text };
    }
    const { text } = lastRead;
    const end = from + PART_LENGTH;
    const part = text.slice(from, end);
    return new ToolResult(end < text.length ? `${part}\n\n[This is not all. Read on with start: ${end}. The file has ${text.length} characters.]` : part, { blocks });
}

/** Registers the tool with which the model reads files that MCP servers only link to. */
export function initLinkedFiles() {
    ToolManager.registerFunctionTool({
        name: READ_LINKED_FILE,
        displayName: t`Read a linked file`,
        description: 'Read a file that the result of a tool links to. Use it when you need what is in the file. Long texts come in parts.',
        parameters: {
            type: 'object',
            properties: {
                uri: { type: 'string', description: 'Address of the file, exactly as in the result' },
                start: { type: 'integer', description: 'Where to go on in a long text' },
            },
            required: ['uri'],
        },
        formatMessage: () => t`Reading a linked file`,
        shouldRegister: async () => getLinkedFiles().length > 0,
        action: runReadTool,
    });
}
