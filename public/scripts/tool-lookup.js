import { event_types, eventSource } from '../script.js';
import { t } from './i18n.js';
import { getSkillsToLookUp } from './skills.js';
import { FIND_TOOLS, getSkillAccess, SKILL_TOOLS, toolEvents, TOOL_RULE, TOOL_STATE } from './tool-access.js';
import { ToolManager } from './tool-calling.js';

/** The model gets at most this many tools and skills from one search. */
const MAX_RESULTS = 10;

/**
 * Names of the tools, and entries of the skills, that the model looked up in this chat.
 * @type {Set<string>}
 */
const foundTools = new Set();

/**
 * Whether the model looked up a tool or a skill in this chat, so that it can use it from now on.
 * @param {string} name Name of the tool, or entry of the skill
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
 * @typedef {object} LookupItem A tool or a skill that the model can look up.
 * @property {string} id Name of the tool, or entry of the skill
 * @property {string} name Name for the model
 * @property {string} names All names that can be searched
 * @property {string} description What it is for
 * @property {boolean} isSkill Whether it is a skill
 */

/** @returns {Promise<LookupItem[]>} Everything the model can look up */
async function getItems() {
    const tools = (await getToolsToLookUp()).map(tool => ({ id: tool.name, name: tool.name, names: [tool.name, tool.displayName, tool.connection?.name].join(' '), description: tool.description, isSkill: false }));
    const skills = getSkillsToLookUp().map(skill => ({ id: getSkillAccess(skill).entry, name: skill.modelName, names: skill.name, description: skill.description, isSkill: true }));
    return [...tools, ...skills];
}

/**
 * Finds the tools and skills that fit best. A word in the name counts more than one in the description.
 * @param {LookupItem[]} items Items to search
 * @param {string} query What the model is looking for
 * @returns {LookupItem[]} Items that contain a word of the query, best first
 */
function searchItems(items, query) {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1);
    return items
        .map(item => {
            const names = item.names.toLowerCase();
            const description = item.description.toLowerCase();
            return { item, score: words.reduce((sum, word) => sum + (names.includes(word) ? 3 : 0) + (description.includes(word) ? 1 : 0), 0) };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_RESULTS)
        .map(({ item }) => item);
}

/** Registers the tool that lets the model look up the tools that are on demand. */
export function initToolLookup() {
    // The names may mean nothing in another chat, and every found tool adds to the prompt
    eventSource.on(event_types.CHAT_CHANGED, () => foundTools.clear());

    ToolManager.registerFunctionTool({
        name: FIND_TOOLS,
        displayName: t`Find tools`,
        description: 'There are more tools and skills than the ones you see. Use this to search for them when you need to do something you have no tool or skill for. You can use what it finds right after.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'A few English words about what you want to do' },
            },
            required: ['query'],
        },
        shouldRegister: async () => (await getItems()).length > 0,
        action: async ({ query }) => {
            const items = await getItems();
            const matches = searchItems(items, String(query ?? ''));
            if (!matches.length) {
                return `Nothing matches. These can be found: ${items.map(item => item.name).join(', ') || 'none'}`;
            }
            matches.forEach(item => foundTools.add(item.id));
            toolEvents.dispatchEvent(new Event('change'));
            const format = (title, found) => found.length ? [`${title}:\n${found.map(item => `- ${item.name}: ${item.description}`).join('\n')}`] : [];
            return [
                ...format('You can use these tools now', matches.filter(item => !item.isSkill)),
                ...format(`You can load these skills with ${SKILL_TOOLS.LOAD} now`, matches.filter(item => item.isSkill)),
            ].join('\n\n');
        },
    });
}
