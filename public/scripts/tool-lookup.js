import { event_types, eventSource } from '../script.js';
import { t } from './i18n.js';
import { FIND_TOOLS, TOOL_RULE, TOOL_STATE } from './tool-access.js';
import { ToolManager } from './tool-calling.js';

/** The model gets at most this many tools from one search. */
const MAX_RESULTS = 10;

/**
 * Names of the tools the model looked up in this chat.
 * @type {Set<string>}
 */
const foundTools = new Set();

/**
 * Whether the model looked up a tool in this chat, so that it can use it from now on.
 * @param {string} name Name of the tool
 * @returns {boolean} Whether it was found
 */
export function isToolFound(name) {
    return foundTools.has(name);
}

/**
 * Gets the tools that the model can look up, without those it already found.
 * @returns {Promise<import('./tool-calling.js').ToolDefinition[]>} Tools
 */
export async function getToolsToLookUp() {
    const tools = [];
    for (const tool of ToolManager.tools) {
        const { state, rule } = tool.access;
        if (state === TOOL_STATE.DEMAND && rule !== TOOL_RULE.BLOCKED && !isToolFound(tool.name) && await tool.shouldRegister()) {
            tools.push(tool);
        }
    }
    return tools;
}

/**
 * Finds the tools that fit best. A word in the name counts more than one in the description.
 * @param {import('./tool-calling.js').ToolDefinition[]} tools Tools to search
 * @param {string} query What the model is looking for
 * @returns {import('./tool-calling.js').ToolDefinition[]} Tools that contain a word of the query, best first
 */
function searchTools(tools, query) {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1);
    return tools
        .map(tool => {
            const names = [tool.name, tool.displayName, tool.connection?.name].join(' ').toLowerCase();
            const description = tool.description.toLowerCase();
            return { tool, score: words.reduce((sum, word) => sum + (names.includes(word) ? 3 : 0) + (description.includes(word) ? 1 : 0), 0) };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_RESULTS)
        .map(({ tool }) => tool);
}

/** Registers the tool that lets the model look up the tools that are on demand. */
export function initToolLookup() {
    // The names of the tools may mean nothing in another chat, and every found tool adds to the prompt
    eventSource.on(event_types.CHAT_CHANGED, () => foundTools.clear());

    ToolManager.registerFunctionTool({
        name: FIND_TOOLS,
        displayName: t`Find tools`,
        description: 'There are more tools than the ones you see. Use this to search for them when you need to do something you have no tool for. You can use the tools it finds right after.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'A few English words about what the tool should do' },
            },
            required: ['query'],
        },
        shouldRegister: async () => (await getToolsToLookUp()).length > 0,
        action: async ({ query }) => {
            const tools = await getToolsToLookUp();
            const matches = searchTools(tools, String(query ?? ''));
            if (!matches.length) {
                return `No tool matches. These can be found: ${tools.map(tool => tool.name).join(', ') || 'none'}`;
            }
            matches.forEach(tool => foundTools.add(tool.name));
            return `You can use these tools now:\n${matches.map(tool => `- ${tool.name}: ${tool.description}`).join('\n')}`;
        },
    });
}
