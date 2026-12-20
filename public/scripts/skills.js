import { chat_metadata, event_types, eventSource, extension_prompt_types, getRequestHeaders, setExtensionPrompt } from '../script.js';
import { extension_settings, saveMetadataDebounced } from './extensions.js';
import { t } from './i18n.js';
import { getSkillTools } from './skill-tools.js';
import { checkPermissions, forgetToolAccess, getSkillAccess, SKILL_TOOLS, setToolState, toolEvents, TOOL_STATE } from './tool-access.js';
import { ToolManager } from './tool-calling.js';
import { isToolFound } from './tool-lookup.js';
import { hideMacros, uuidv4 } from './utils.js';

/**
 * @typedef {object} Skill A folder with instructions for the model, and files that belong to them.
 * @property {string} id Unique id
 * @property {string} modelName Name under which the model knows it
 * @property {string} name Name
 * @property {string} description When the model should use it
 * @property {'own'|'linked'|'extension'} kind Copy that belongs to the user, folder somewhere else on the computer, or part of an extension
 * @property {string} [extension] Folder of the extension it belongs to
 * @property {string} [folder] Where a linked skill is
 * @property {string} folderName Name of its folder
 * @property {{url: string, version: string, installedAt: number}} [source] Where a copy is from
 * @property {boolean} [canRestore] Whether the state before the last update is still there
 * @property {string} [license] License
 * @property {string} [compatibility] What it needs
 * @property {string} [allowedTools] Tools it would like to use without questions. Only shown, it gives no rights.
 * @property {string[]} problems What is wrong with its description
 * @property {string} [error] Why it cannot be used
 * @property {{path: string, size: number}[]} files Its files
 * @property {string} revision Identifies the current content of its files, empty if scripts are not allowed
 * @property {string} [snapshot] Identifies the current state of its files, quicker but less exact than the revision
 */

/** @typedef {{root: string, name: string, description: string, files: number, problems: string[], error?: string}} FoundSkill A skill that can be added */

const PROMPT_KEY = 'skills';
const METADATA_KEY = 'skills';
const MAX_NAME_LENGTH = 64;
const MAX_LISTED_FILES = 200;
/** Files that the server can run, see src/skills/scripts.js */
const SCRIPT_FILE = /\.(py|[mc]?js|sh|bash|ps1|rb)$/i;

/** @type {Skill[]} */
let skills = [];
let canRunScripts = false;
let canUseFolders = false;

/**
 * What the server gave last for the skills in use, for prompts that are only counted.
 * @type {Map<string, {instructions: string, files: {path: string, size: number}[], snapshot: string}>}
 */
const loadedContents = new Map();

/**
 * Ids of the skills by the names that the model got with the last prompt. A name can stand for another skill as soon as one is added or removed.
 * @type {Map<string, string>}
 */
let sentNames = new Map();

const onChanged = () => toolEvents.dispatchEvent(new Event('change'));

/**
 * Sends a request to the skills part of the server.
 * @param {string} route Route
 * @param {object|FormData} [body] Request body
 * @param {AbortSignal} [signal] Cancels the request
 * @returns {Promise<any>} Answer
 */
export async function requestSkills(route, body = {}, signal = undefined) {
    const isUpload = body instanceof FormData;
    const response = await fetch(`/api/skills/${route}`, { method: 'POST', headers: getRequestHeaders({ omitContentType: isUpload }), body: isUpload ? body : JSON.stringify(body), signal });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || t`The skill request failed.`);
    }
    return result;
}

/**
 * Gives every skill a name that the model can use. A second skill with the same name gets a number.
 * @param {Omit<Skill, 'modelName'>[]} list Skills
 * @returns {Skill[]} The same skills with their names
 */
function addModelNames(list) {
    const used = new Set();
    return list.map(skill => {
        const base = skill.name.trim().replace(/\s+/g, '-').slice(0, MAX_NAME_LENGTH) || skill.folderName;
        let modelName = base;
        for (let i = 2; used.has(modelName); i++) {
            modelName = `${base}-${i}`;
        }
        used.add(modelName);
        return { ...skill, modelName };
    });
}

/** Loads the list of skills from the server. */
export async function refreshSkills() {
    const result = await requestSkills('list');
    skills = addModelNames(result.skills);
    ({ canRunScripts, canUseFolders } = result);
    // What the user allowed for scripts counts only as long as the files are the same
    canRunScripts && skills.filter(skill => !skill.error).forEach(skill => checkPermissions(getSkillAccess(skill).entry, skill.revision));
    onChanged();
}

/**
 * Gets all skills, without those of extensions that are turned off.
 * @returns {Skill[]} Skills
 */
export function getSkills() {
    return skills.filter(skill => !skill.extension || !extension_settings.disabledExtensions.includes(skill.extension));
}

/**
 * Whether the user may add folders on the computer that runs SillyTavern.
 * @returns {boolean} Whether it is allowed
 */
export function areSkillFoldersAllowed() {
    return canUseFolders;
}

const getState = skill => getSkillAccess(skill).state;
const isFound = skill => isToolFound(getSkillAccess(skill).entry);
const isUsable = skill => !skill.error && getState(skill) !== TOOL_STATE.OFF;

/**
 * Gets the ids of the skills that were loaded in this chat, also of those that cannot be used right now.
 * @returns {string[]} Ids
 */
const getLoadedIds = () => chat_metadata[METADATA_KEY]?.loaded ?? [];

/**
 * Whether the instructions of a skill are part of the prompt in this chat.
 * @param {Skill} skill The skill
 * @returns {boolean} Whether it is in use
 */
export const isSkillLoaded = skill => isUsable(skill) && getLoadedIds().includes(skill.id);

/** @returns {Skill[]} Skills that are on demand, and that the model did not find yet */
export function getSkillsToLookUp() {
    return getSkills().filter(skill => isUsable(skill) && getState(skill) === TOOL_STATE.DEMAND && !isFound(skill) && !isSkillLoaded(skill));
}

/** @returns {Skill[]} Skills that the model knows about */
export function getOfferedSkills() {
    return getSkills().filter(skill => isUsable(skill) && (getState(skill) === TOOL_STATE.ALWAYS || isFound(skill) || isSkillLoaded(skill)));
}

/**
 * Finds the skill that the model means.
 * @param {any} name Name that the model gave
 * @returns {Skill|undefined} The skill, if the model can use it
 */
export function findOfferedSkill(name) {
    const offered = getOfferedSkills();
    const names = [...sentNames, ...offered.map(skill => [skill.modelName, skill.id])];
    const wanted = String(name ?? '').trim().toLowerCase();
    const [, id] = names.find(([x]) => x === name) ?? names.find(([x]) => x.toLowerCase() === wanted) ?? [];
    return offered.find(skill => skill.id === id);
}

/**
 * Gets the state of a skill whose instructions the model has.
 * @param {Skill} skill The skill
 * @returns {string|undefined} Identifies the state of its files
 */
export const getLoadedSnapshot = skill => loadedContents.get(skill.id)?.snapshot;

/** @param {object} changes Changes for what this chat remembers about skills */
function changeMetadata(changes) {
    chat_metadata[METADATA_KEY] = { ...chat_metadata[METADATA_KEY], ...changes };
    saveMetadataDebounced();
    onChanged();
}

/**
 * Loads a skill in this chat. Its instructions stay in the prompt until it is unloaded.
 * @param {Skill} skill The skill
 */
export async function loadSkill(skill) {
    if (!isUsable(skill)) {
        throw new Error(skill.error || t`The skill "${skill.name}" is off. Turn it on in the Tools menu first.`);
    }
    const metadata = chat_metadata;
    const content = await requestSkills('load', { id: skill.id });
    if (metadata !== chat_metadata) {
        throw new Error(t`The chat was changed.`);
    }
    loadedContents.set(skill.id, content);
    changeMetadata({ loaded: [...new Set([...getLoadedIds(), skill.id])] });
}

/**
 * Takes the instructions of a skill out of the prompt of this chat.
 * @param {Skill} skill The skill
 */
export function unloadSkill(skill) {
    changeMetadata({ loaded: getLoadedIds().filter(id => id !== skill.id) });
}

/**
 * Gets the id of the folder in which the scripts of this chat work.
 * @returns {string} Id
 */
export function getWorkspace() {
    // A branch starts with the metadata of its chat, but with another integrity id. It gets a folder of its own.
    const chatId = chat_metadata.integrity ?? null;
    const workspace = chat_metadata[METADATA_KEY]?.workspace;
    if (workspace?.id && workspace.chatId === chatId) {
        return workspace.id;
    }
    const id = uuidv4();
    changeMetadata({ workspace: { id, chatId } });
    return id;
}

/**
 * Creates the text with the instructions of the skills in use.
 * @param {import('./openai.js').ChatCompletionSettings} [settings] Settings of the request, defaults to the selected ones
 * @returns {string} Text for the prompt, empty if there are none
 */
export function getSkillsPrompt(settings = undefined) {
    const canReadFiles = ToolManager.isToolCallingSupported(settings);
    const parts = getSkills().filter(skill => isSkillLoaded(skill) && loadedContents.has(skill.id)).map(skill => {
        const { instructions, files } = loadedContents.get(skill.id);
        const names = files.map(file => file.path).filter(name => name !== 'SKILL.md').slice(0, MAX_LISTED_FILES);
        const fileList = canReadFiles && names.length ? `\n\nFiles of this skill, to read with ${SKILL_TOOLS.READ} when the instructions refer to them:\n${names.join('\n')}` : '';
        return `<skill name="${skill.modelName}">\n${instructions}${fileList}\n</skill>`;
    });
    return parts.length ? `These skills are in use in this chat. Follow their instructions when they fit what is asked.\n\n${parts.join('\n\n')}` : '';
}

/**
 * Puts the instructions of the skills in use into the prompt.
 * @param {boolean} isDryRun Whether the prompt is only counted. Then nothing is loaded again.
 * @param {import('./openai.js').ChatCompletionSettings} [settings] Settings of the request, defaults to the selected ones
 */
export async function addSkillsToPrompt(isDryRun, settings = undefined) {
    if (!isDryRun) {
        sentNames = new Map(getOfferedSkills().map(skill => [skill.modelName, skill.id]));
    }
    const toLoad = getSkills().filter(skill => isSkillLoaded(skill) && !(isDryRun && loadedContents.has(skill.id)));
    await Promise.all(toLoad.map(async skill => {
        try {
            // Always loaded again, because the files may have changed
            loadedContents.set(skill.id, await requestSkills('load', { id: skill.id }));
        } catch (error) {
            loadedContents.delete(skill.id);
            console.error(`[Skills] ${skill.name}:`, error);
            isDryRun || toastr.warning(error.message, t`Skill "${skill.name}" not added to the prompt`);
        }
    }));
    // What looks like a macro in a skill is an example or a template, so it has to stay
    setExtensionPrompt(PROMPT_KEY, hideMacros(getSkillsPrompt(settings)), extension_prompt_types.IN_PROMPT, 0);
}

/** Registers the tools with which the model uses the skills. Their descriptions name the skills, so this runs when something changed. */
function registerSkillTools() {
    const offered = getOfferedSkills();
    for (const tool of getSkillTools(offered, canRunScripts)) {
        ToolManager.unregisterFunctionTool(tool.name);
        // Without skills there are no tools for them
        offered.length && ToolManager.registerFunctionTool(tool);
    }
}

/**
 * Gets what a skill can do on the computer that runs SillyTavern. Empty if scripts are not allowed there.
 * @param {Skill} skill The skill
 * @returns {import('./tool-entries.js').ToolRow[]} Rows for the list
 */
export function getSkillRows(skill) {
    if (!canRunScripts || skill.error) {
        return [];
    }
    const scripts = skill.files.map(file => file.path).filter(name => SCRIPT_FILE.test(name));
    return [
        ...(scripts.length ? [{ tool: /** @type {const} */ ('scripts'), title: t`Run skill scripts`, about: scripts.join(', ') }] : []),
        { tool: /** @type {const} */ ('code'), title: t`Run code written by the model`, about: '' },
    ].map(row => ({ ...row, rule: getSkillAccess(skill, row.tool).rule }));
}

/**
 * Looks for skills at an address, in a folder or in a file.
 * @param {string|File} place Where to look
 * @returns {Promise<{token: string, skills: FoundSkill[], note: string, needsPermission: boolean}>} What can be added, and whether the user has to allow it first
 */
export async function findSkills(place) {
    if (place instanceof File) {
        const body = new FormData();
        body.append('avatar', place);
        return requestSkills('find', body);
    }
    return requestSkills('find', { address: place });
}

/**
 * Adds skills that were found, and turns them on.
 * @param {string} token Identifies the search
 * @param {string[]} roots Folders of the skills
 * @param {boolean} [isAllowed] Whether the user allowed it. Only folders on the computer of SillyTavern do not need it.
 * @returns {Promise<Skill[]>} The skills
 */
export async function addSkills(token, roots, isAllowed = false) {
    const { ids } = await requestSkills('install', { token, roots, isAllowed });
    await refreshSkills();
    const added = getSkills().filter(skill => ids.includes(skill.id));
    added.forEach(skill => setToolState(getSkillAccess(skill).entry, TOOL_STATE.ALWAYS));
    return added;
}

/**
 * Saves a skill that the user wrote. A new one is turned on.
 * @param {{id?: string, name: string, description: string, instructions: string}} details The skill, with the id of the one to change
 * @returns {Promise<Skill>} The skill
 */
export async function writeSkill(details) {
    const { id } = await requestSkills('write', details);
    if (loadedContents.has(id)) {
        loadedContents.set(id, await requestSkills('load', { id }));
    }
    await refreshSkills();
    const skill = getSkills().find(skill => skill.id === id);
    details.id || setToolState(getSkillAccess(skill).entry, TOOL_STATE.ALWAYS);
    return skill;
}

/**
 * Whether the user can change a skill in SillyTavern. One from a website would lose the changes with the next update.
 * @param {Skill} skill The skill
 * @returns {boolean} Whether it is possible
 */
export const isSkillEditable = skill => skill.kind === 'own' && !skill.source?.url && !skill.error;

/**
 * Gets the newest state of a skill from where it was installed.
 * @param {Skill} skill The skill
 * @returns {Promise<boolean>} Whether there was something new
 */
export async function updateSkill(skill) {
    const { isUpdated } = await requestSkills('update', { id: skill.id });
    await refreshSkills();
    return isUpdated;
}

/**
 * Goes back to the state before the last update.
 * @param {Skill} skill The skill
 */
export async function restoreSkill(skill) {
    await requestSkills('restore', { id: skill.id });
    await refreshSkills();
}

/**
 * Removes a skill and what was set for it.
 * @param {Skill} skill The skill
 */
export async function removeSkill(skill) {
    await requestSkills('remove', { id: skill.id });
    forgetToolAccess(getSkillAccess(skill).entry);
    await refreshSkills();
}

/**
 * Gets the instructions of a skill.
 * @param {Skill} skill The skill
 * @returns {Promise<string>} The instructions
 */
export async function getSkillInstructions(skill) {
    return (await requestSkills('load', { id: skill.id })).instructions;
}

/** Loads the skills of the user and gives the model the tools for them. */
export async function initSkills() {
    toolEvents.addEventListener('change', registerSkillTools);
    eventSource.on(event_types.CHAT_CHANGED, onChanged);
    await refreshSkills().catch(error => console.error('[Skills] Could not load the skills:', error));
}
