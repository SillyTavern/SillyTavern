import YAML from 'yaml';

/** Name of the file that makes a folder a skill. */
export const SKILL_FILE = 'SKILL.md';

// The block with the values, and the instructions after it
const CONTENT = /^\uFEFF?\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;

/** A problem with a skill that the user can be told about. */
export class SkillError extends Error { }

/**
 * @typedef {object} SkillDescription What the first lines of a SKILL.md say.
 * @property {string} name Name of the skill
 * @property {string} description What it does and when to use it
 * @property {string} license Its license
 * @property {string} compatibility What it needs
 * @property {string} allowedTools Tools it would like to use without asking. Only shown, it gives no rights.
 * @property {string[]} problems What does not follow the specification, but does not stop the skill from working
 */

/**
 * Reads the block at the start of the file.
 * @param {string} text The block
 * @returns {Record<string, any>} Values
 */
function parseValues(text) {
    try {
        return YAML.parse(text) ?? {};
    } catch {
        // Common in real skills: a description with a colon, but without quotes
        const quoted = text.replace(/^([\w-]+):[ \t]+(?!["'|>[{])(.*:(?:\s.*)?)$/gm, (_, key, value) => `${key}: ${JSON.stringify(value.trim())}`);
        return YAML.parse(quoted) ?? {};
    }
}

/**
 * Reads a SKILL.md.
 * @param {string} content Content of the file
 * @param {string} folder Name of the folder it is in, empty if it is not known
 * @returns {{description: SkillDescription, instructions: string}} Description, and the instructions for the model
 */
export function parseSkillFile(content, folder = '') {
    const [, block, instructions] = CONTENT.exec(content) ?? [];
    if (block === undefined) {
        throw new SkillError(`The ${SKILL_FILE} does not start with a name and description between two lines of "---".`);
    }

    let values;
    try {
        values = parseValues(block);
    } catch (error) {
        throw new SkillError(`The first lines of the ${SKILL_FILE} are not valid: ${error.message.split('\n')[0]}`);
    }
    const getText = key => ['string', 'number', 'boolean'].includes(typeof values[key]) ? String(values[key]).trim() : Array.isArray(values[key]) ? values[key].join(', ') : '';
    const description = getText('description');
    const name = getText('name') || folder;
    if (!description) {
        throw new SkillError(`The ${SKILL_FILE} has no description, so the model cannot know when to use it.`);
    }
    if (!name) {
        throw new SkillError(`The ${SKILL_FILE} has no name.`);
    }

    const problems = [];
    if (!NAME.test(name) || name.length > MAX_NAME_LENGTH) {
        problems.push(`The name should have at most ${MAX_NAME_LENGTH} characters, and only lowercase letters, digits and single hyphens.`);
    }
    if (description.length > MAX_DESCRIPTION_LENGTH) {
        problems.push(`The description is longer than ${MAX_DESCRIPTION_LENGTH} characters.`);
    }
    return {
        description: {
            name,
            description,
            license: getText('license'),
            compatibility: getText('compatibility'),
            allowedTools: getText('allowed-tools'),
            problems,
        },
        instructions: (instructions ?? '').trim(),
    };
}

/**
 * Turns what the user entered into a name that follows the specification.
 * @param {string} name Name, for example "Campaign journal"
 * @returns {string} Name, for example "campaign-journal"
 */
function toSkillName(name) {
    const result = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, MAX_NAME_LENGTH).replace(/^-|-$/g, '');
    if (!result) {
        throw new SkillError('The skill needs a name with letters from a to z or digits.');
    }
    return result;
}

/**
 * Writes the content of a SKILL.md.
 * @param {{name: string, description: string, instructions: string}} skill What the user wrote
 * @param {string} [previous] Content so far. Its other values, like the license, stay.
 * @returns {{name: string, content: string}} Name of the skill, and the new content
 */
export function createSkillFile(skill, previous = '') {
    const [name, description, instructions] = [skill.name, skill.description, skill.instructions].map(text => String(text ?? '').trim());
    if (!description) {
        throw new SkillError('The skill needs a description, so that the model knows when to use it.');
    }
    if (description.length > MAX_DESCRIPTION_LENGTH) {
        throw new SkillError(`The description can have at most ${MAX_DESCRIPTION_LENGTH} characters.`);
    }
    if (!instructions) {
        throw new SkillError('The skill needs instructions.');
    }
    const [, block = ''] = CONTENT.exec(previous) ?? [];
    const parsed = YAML.parseDocument(block);
    const values = parsed.errors.length ? new YAML.Document(parseValues(block)) : parsed;
    // A name that was there before can be anything that worked so far
    const newName = name && name === String(values.get('name') ?? '') ? name : toSkillName(name);
    values.set('name', newName);
    values.set('description', description);
    return { name: newName, content: `---\n${values.toString({ lineWidth: 0 })}---\n\n${instructions}\n` };
}
