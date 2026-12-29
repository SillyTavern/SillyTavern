import { t } from './i18n.js';
import { findOfferedSkill, getLoadedSnapshot, getOfferedSkills, isSkillLoaded, loadSkill, requestSkills } from './skills.js';
import { SKILL_TOOLS } from './tool-access.js';
import { ToolResult } from './tool-calling.js';
import { humanFileSize } from './utils.js';

/** @typedef {import('./skills.js').Skill} Skill */

/**
 * Finds a skill for a tool call.
 * @param {any} name Name that the model gave
 * @returns {Skill} The skill
 */
function findSkill(name) {
    const skill = findOfferedSkill(name);
    if (!skill) {
        throw new Error(`There is no skill "${name}". These are there: ${getOfferedSkills().map(x => x.modelName).join(', ') || 'none'}`);
    }
    return skill;
}

/** The instructions are loaded again for every request, so the model has the new ones when it reads this. */
const createChangedResult = () => new ToolResult('The files of this skill changed in the meantime, so nothing was done. Its current instructions are in the system prompt now. Check them before you try again.', { isError: true });

async function runLoadTool({ skill: name }) {
    const skill = findSkill(name);
    if (isSkillLoaded(skill)) {
        return `The skill "${skill.modelName}" is already in use. Its instructions are in the system prompt.`;
    }
    await loadSkill(skill);
    return `The skill "${skill.modelName}" is in use now. Its instructions are in the system prompt. Follow them.`;
}

async function runReadTool({ skill: name, path, start }, { signal }) {
    const skill = findSkill(name);
    const result = await requestSkills('read', { id: skill.id, path, start, snapshot: getLoadedSnapshot(skill) }, signal);
    if (result.kind === 'changed') {
        return createChangedResult();
    }
    if (result.kind === 'image') {
        return new ToolResult(`The image "${path}", shown to the user.`, { blocks: [{ type: 'image', url: result.url, title: path }] });
    }
    if (result.kind === 'binary') {
        return `"${path}" is no text (${humanFileSize(result.size)}).`;
    }
    return result.next === null ? result.text : `${result.text}\n\n[This is not all. Read on with start: ${result.next}. The file has ${result.length} characters.]`;
}

/**
 * Creates the tools with which the model uses skills.
 * @param {Skill[]} offered Skills that the model knows about
 * @returns {import('./tool-calling.js').ToolRegistration[]} Tools
 */
export function getSkillTools(offered) {
    const loaded = offered.filter(isSkillLoaded);
    // Those in use are in the system prompt already. If they were listed, the model would load them again.
    const catalog = offered.filter(x => !loaded.includes(x)).map(skill => `- ${skill.modelName}: ${skill.description.replace(/\s+/g, ' ')}`).join('\n');
    const skill = { type: 'string', description: 'Name of the skill' };
    return [
        {
            name: SKILL_TOOLS.LOAD,
            displayName: t`Use a skill`,
            description: `Skills are instructions for certain tasks. When one fits what the user asks for, load it before you start, and follow it. These skills are there:\n${catalog}`,
            parameters: { type: 'object', properties: { skill }, required: ['skill'] },
            formatMessage: () => t`Loading a skill`,
            shouldRegister: async () => loaded.length < offered.length,
            action: runLoadTool,
        },
        {
            name: SKILL_TOOLS.READ,
            displayName: t`Read a skill file`,
            description: 'Read a file that belongs to a skill in use. Long texts come in parts.',
            parameters: {
                type: 'object',
                properties: {
                    skill,
                    path: { type: 'string', description: 'Path of the file in the skill' },
                    start: { type: 'integer', description: 'Where to go on in a long text' },
                },
                required: ['skill', 'path'],
            },
            formatMessage: () => t`Reading a skill file`,
            shouldRegister: async () => loaded.some(x => x.files.length > 1),
            action: runReadTool,
        },
    ];
}
