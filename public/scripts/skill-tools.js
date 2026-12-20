import { chat } from '../script.js';
import { t } from './i18n.js';
import { findOfferedSkill, getLoadedSnapshot, getOfferedSkills, getWorkspace, isSkillLoaded, loadSkill, refreshSkills, requestSkills } from './skills.js';
import { getSkillAccess, isAllowedToRun, SKILL_TOOLS, TOOL_RULE } from './tool-access.js';
import { ToolResult } from './tool-calling.js';
import { humanFileSize } from './utils.js';

/** @typedef {import('./skills.js').Skill} Skill */

// eslint-disable-next-line no-control-regex
const FORBIDDEN_IN_FILE_NAMES = /[/\\?<>:*|"\x00-\x1f\x80-\x9f]/g;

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

/**
 * Gets the files in the chat that a script can read.
 * @returns {{name: string, url: string}[]} Files with different names. If some had the same, the newest keeps it.
 */
function getChatFiles() {
    const getList = value => Array.isArray(value) ? value : [];
    const urls = chat.flatMap(({ extra }) => [...getList(extra?.files), ...getList(extra?.media)])
        .filter(file => typeof file?.url === 'string' && new URL(file.url, window.location.origin).origin === window.location.origin)
        .map(file => /** @type {const} */ ([file.url, file.name || file.url.split('/').pop()]));
    const names = new Set();
    return [...new Map(urls)].reverse().map(([url, name]) => {
        // What file systems do not allow in a name is removed here already, so that the user sees the name that the script gets
        const [, base, extension] = /^(.*?)(\.[^.]*)?$/s.exec(String(name).replace(FORBIDDEN_IN_FILE_NAMES, '')) ?? [];
        const getName = number => `${base}${number > 1 ? ` (${number})` : ''}${extension ?? ''}`;
        let number = 1;
        while (names.has(getName(number).toLowerCase())) number++;
        names.add(getName(number).toLowerCase());
        return { name: getName(number), url };
    }).reverse();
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
        return `"${path}" is no text (${humanFileSize(result.size)}). Only a script can work with it.`;
    }
    return result.next === null ? result.text : `${result.text}\n\n[This is not all. Read on with start: ${result.next}. The file has ${result.length} characters.]`;
}

/**
 * Turns the result of a script into text for the model and blocks for the user.
 * @param {{exitCode: number?, output: string, errors: string, isTimeout: boolean, created: {name: string, url: string, size: number, isImage: boolean}[], skipped: string[]}} result Result of the server
 * @returns {ToolResult} Tool result
 */
function createScriptResult({ exitCode, output, errors, isTimeout, created, skipped }) {
    const text = [
        isTimeout ? 'The script took too long and was stopped.' : `Exit code: ${exitCode}`,
        output.trim() && `Output:\n${output.trim()}`,
        errors.trim() && `Errors:\n${errors.trim()}`,
        created.length && `New files, shown to the user:\n${created.map(file => `${file.name} (${humanFileSize(file.size)})`).join('\n')}`,
        skipped.length && `New files that the user does not see, because they are too many or too large:\n${skipped.join('\n')}`,
    ].filter(Boolean).join('\n\n');
    /** @type {import('./tool-calling.js').ToolResultBlock[]} */
    const blocks = created.map(({ name, url, size, isImage }) => isImage ? { type: 'image', url, title: name } : { type: 'file', url, name, size });
    return new ToolResult(text, { blocks, isError: exitCode !== 0 });
}

/**
 * Gets everything that a script would run with, in the form that the server gets and that the user sees before.
 * @param {any} parameters What the model wrote
 * @param {AbortSignal} signal Cancels the request
 * @returns {Promise<{script: string, isOwnCode: boolean, args: string[], files: Record<string, string>, attachments: {name: string, url: string}[], workspace: string}>} The run
 */
async function getScriptRun({ script, is_own_code: isOwnCode, args, files }, signal) {
    const run = {
        script: String(script),
        isOwnCode: !!isOwnCode,
        args: Array.isArray(args) ? args.map(String) : [],
        files: Object.fromEntries(Object.entries(Object(files)).map(([path, text]) => [path, typeof text === 'string' ? text : JSON.stringify(text)])),
        attachments: getChatFiles(),
        workspace: getWorkspace(),
    };
    if (run.isOwnCode && !Object.hasOwn(run.files, run.script)) {
        // Written by an earlier call. It is sent back, so that exactly what the user sees is what runs.
        run.files[run.script] = (await requestSkills('own-script', { workspace: run.workspace, script: run.script }, signal)).text;
    }
    return run;
}

async function runScriptTool({ skill: name, ...parameters }, { signal }) {
    // What the user allowed counts only for the files that the skill has right now
    await refreshSkills();
    const skill = findSkill(name);
    const loadedSnapshot = getLoadedSnapshot(skill);
    if (loadedSnapshot && loadedSnapshot !== skill.snapshot) {
        return createChangedResult();
    }
    const run = await getScriptRun(parameters, signal);
    const parts = [
        { title: t`Script`, text: run.script },
        run.args.length && { title: t`Arguments`, text: JSON.stringify(run.args) },
        ...Object.entries(run.files).map(([path, text]) => ({ title: t`File to create: ${path}`, text })),
        run.attachments.length && { title: t`Readable chat files`, text: run.attachments.map(file => file.name).join('\n') },
    ].filter(Boolean);
    const details = { title: run.isOwnCode ? t`Code from the model` : run.script, source: skill.name, parts };
    if (!await isAllowedToRun(getSkillAccess(skill, run.isOwnCode ? 'code' : 'scripts'), details, signal)) {
        return new ToolResult('The user did not allow this. It was not run.', { isError: true });
    }
    return createScriptResult(await requestSkills('run', { ...run, id: skill.id, revision: skill.revision }, signal));
}

/**
 * Creates the tools with which the model uses skills.
 * @param {Skill[]} offered Skills that the model knows about
 * @param {boolean} canRunScripts Whether scripts are allowed on the server
 * @returns {import('./tool-calling.js').ToolRegistration[]} Tools
 */
export function getSkillTools(offered, canRunScripts) {
    const isRunnable = skill => /** @type {const} */ (['scripts', 'code']).some(tool => getSkillAccess(skill, tool).rule !== TOOL_RULE.BLOCKED);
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
        {
            name: SKILL_TOOLS.RUN,
            displayName: t`Run a skill script`,
            description: 'Run a script that belongs to a skill in use, or one that you write for it. It runs in a work folder that stays the same in this chat. The files of the chat are in its folder "input". New files are shown to the user. Nobody can answer questions of the script.',
            parameters: {
                type: 'object',
                properties: {
                    skill,
                    script: { type: 'string', description: 'Path of the script in the skill, or of your own script in the work folder. Python, JavaScript, Bash, PowerShell or Ruby.' },
                    is_own_code: { type: 'boolean', description: 'Whether it is a script that you wrote with "files"' },
                    args: { type: 'array', items: { type: 'string' }, description: 'Arguments. {skill} stands for the folder of the skill.' },
                    files: { type: 'object', additionalProperties: { type: 'string' }, description: 'Text files to write into the work folder first, by path' },
                },
                required: ['skill', 'script'],
            },
            formatMessage: () => t`Running a script`,
            shouldRegister: async () => canRunScripts && loaded.some(isRunnable),
            action: runScriptTool,
        },
    ];
}
