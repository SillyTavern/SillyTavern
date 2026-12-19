import { event_types, eventSource } from '../script.js';
import { t } from './i18n.js';
import { getSkillsToLookUp } from './skills.js';
import { FIND_TOOLS, getSkillAccess, SKILL_TOOLS, toolEvents, TOOL_RULE, TOOL_STATE } from './tool-access.js';
import { ToolManager } from './tool-calling.js';
import { searchItems } from './tool-search.js';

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
 * @param {import('./tool-calling.js').ToolDefinition} tool A tool
 * @returns {string} What its parameters are, as text to search
 */
function getParameterText(tool) {
    const { properties } = tool.toFunctionOpenAI().function.parameters ?? {};
    return Object.entries(properties ?? {}).flatMap(([name, value]) => [name, value?.description, value?.enum]).flat().join(' ');
}

/**
 * @typedef {object} LookupItem A tool or a skill that the model can look up.
 * @property {string} id Name of the tool, or entry of the skill
 * @property {string} name Name for the model
 * @property {string} names All names that can be searched
 * @property {string} description What it is for
 * @property {string} details Other text that can be searched
 * @property {boolean} isSkill Whether it is a skill
 */

/** @returns {Promise<LookupItem[]>} Everything the model can look up */
async function getItems() {
    const tools = (await getToolsToLookUp()).map(tool => ({ id: tool.name, name: tool.name, names: [tool.name, tool.displayName, tool.connection?.name].join(' '), description: tool.description, details: getParameterText(tool), isSkill: false }));
    const skills = getSkillsToLookUp().map(skill => ({ id: getSkillAccess(skill).entry, name: skill.modelName, names: skill.name, description: skill.description, details: '', isSkill: true }));
    return [...tools, ...skills];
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
            const matches = searchItems(items, String(query ?? ''), MAX_RESULTS);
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
