import { t } from './i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { addSkills, areSkillFoldersAllowed, findSkills, getSkillInstructions, isSkillEditable, isSkillLoaded, loadSkill, removeSkill, restoreSkill, unloadSkill, updateSkill, writeSkill } from './skills.js';
import { TOOL_STATE } from './tool-access.js';
import { create, createButton, createField, createInput } from './tools-ui.js';
import { escapeHtml, humanFileSize } from './utils.js';

/** @typedef {import('./skills.js').Skill} Skill */
/** @typedef {import('./skills.js').FoundSkill} FoundSkill */
/** @typedef {import('./tool-entries.js').ToolEntry} ToolEntry */

/** From this many skills on, one click can pick all of them. */
const MIN_FOR_ALL = 3;

/**
 * Creates a button that changes a skill, and shows what went wrong.
 * @param {Skill} skill The skill
 * @param {string} label Text of the button
 * @param {string} key Identifies the button when the list is drawn again
 * @param {() => any} action What it does
 * @returns {HTMLButtonElement} The button
 */
function createAction(skill, label, key, action) {
    const button = createButton(label, async () => {
        button.disabled = true;
        try {
            await action();
        } catch (error) {
            console.error(`[Skills] ${skill.name}:`, error);
            toastr.error(error.message, skill.name);
        } finally {
            button.disabled = false;
        }
    }, `${key} skill:${skill.id}`);
    return button;
}

/**
 * Shows the instructions and the files of a skill.
 * @param {Skill} skill The skill
 */
async function showSkill(skill) {
    const instructions = await getSkillInstructions(skill);
    const content = create('div', { class: 'skill_view' },
        create('h3', {}, skill.name),
        create('p', {}, skill.description),
        create('pre', { class: 'skill_text' }, instructions || t`This skill has no instructions.`),
        create('h4', {}, t`Files`),
        create('ul', {}, ...skill.files.map(file => create('li', {}, `${file.path} (${humanFileSize(file.size)})`))));
    await new Popup(content, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true, leftAlign: true }).show();
}

/**
 * Asks before a skill is removed.
 * @param {Skill} skill The skill
 */
async function confirmRemove(skill) {
    const text = skill.kind === 'linked' ? t`SillyTavern forgets it. Its folder stays where it is.` : t`Its files are deleted.`;
    if (await Popup.show.confirm(t`Remove "${escapeHtml(skill.name)}"?`, text) === POPUP_RESULT.AFFIRMATIVE) {
        await removeSkill(skill);
    }
}

/**
 * Creates the short text next to the name of a skill.
 * @param {ToolEntry} entry The entry of the skill
 * @returns {HTMLElement|null} The text
 */
export function createSkillStatus({ skill }) {
    if (skill.error) {
        return create('span', { class: 'tools_problem' }, t`Cannot be used`);
    }
    return isSkillLoaded(skill) ? create('span', { class: 'skill_active' }, t`In use in this chat`) : null;
}

/**
 * Creates what an opened skill shows above and below the things it can run.
 * @param {ToolEntry} entry The entry of the skill
 * @param {(form: HTMLFormElement) => void} showForm Shows a form
 * @param {(skills: Skill[]) => void} close Called when the form is done
 * @returns {{about: HTMLElement[], actions: HTMLElement}} Content
 */
export function createSkillDetails({ skill, state }, showForm, close) {
    const isLoaded = isSkillLoaded(skill);
    const where = skill.folder ?? skill.source?.url;
    const facts = [
        skill.license && t`License: ${skill.license}`,
        skill.compatibility && t`Needs: ${skill.compatibility}`,
        skill.allowedTools && t`Wants to use: ${skill.allowedTools}. This only tells you, it allows nothing.`,
    ].filter(Boolean);
    const update = async () => {
        toastr.info(await updateSkill(skill) ? t`The skill has its newest state now.` : t`There is nothing new.`, skill.name);
    };
    const edit = async () => showForm(createSkillEditor(close, skill, await getSkillInstructions(skill)));
    return {
        about: [
            skill.error && create('p', { class: 'tools_problem tools_error' }, skill.error),
            skill.description && create('p', { class: 'skill_about' }, skill.description),
            where && create('p', { class: 'tools_where' }, where),
            ...facts.map(fact => create('p', { class: 'tools_quiet' }, fact)),
            ...skill.problems.map(problem => create('p', { class: 'tools_problem' }, problem)),
        ].filter(Boolean),
        actions: create('div', { class: 'tools_actions' },
            !skill.error && state !== TOOL_STATE.OFF && createAction(skill, isLoaded ? t`Stop using it` : t`Use in this chat`, 'load', () => isLoaded ? unloadSkill(skill) : loadSkill(skill)),
            !skill.error && createAction(skill, t`View`, 'view', () => showSkill(skill)),
            isSkillEditable(skill) && createAction(skill, t`Edit`, 'edit', edit),
            skill.source?.url && createAction(skill, t`Update`, 'update', update),
            skill.canRestore && createAction(skill, t`Back to the version before`, 'restore', () => restoreSkill(skill)),
            skill.kind !== 'extension' && createAction(skill, t`Remove`, 'remove', () => confirmRemove(skill))),
    };
}

/**
 * Creates the list of found skills, to pick from.
 * @param {FoundSkill[]} found Skills
 * @returns {HTMLElement[]} Content. The checkboxes have the name "root".
 */
function createChoices(found) {
    const usable = found.filter(skill => !skill.error);
    const boxes = found.map(skill => create('input', { type: 'checkbox', name: 'root', value: skill.root, checked: !skill.error && usable.length === 1, disabled: !!skill.error }));
    const all = create('input', {
        type: 'checkbox',
        onchange: () => boxes.filter(box => !box.disabled).forEach(box => box.checked = all.checked),
    });
    return [
        usable.length >= MIN_FOR_ALL && create('label', { class: 'checkbox_label' }, all, create('span', {}, t`All ${usable.length} skills`)),
        create('div', { class: 'skill_choices' }, ...found.map((skill, index) => create('label', { class: 'skill_choice' },
            boxes[index],
            create('span', { class: 'tools_tool_text' },
                create('span', { class: 'skill_choice_name' }, skill.name),
                create('span', { class: 'tools_quiet tools_about', title: skill.description }, skill.description),
                ...[skill.error, ...skill.problems].filter(Boolean).map(problem => create('span', { class: 'tools_problem' }, problem)))))),
    ].filter(Boolean);
}

/**
 * Asks whether skills from outside may be used. This happens once, when they are added. Updates do not ask again.
 * @param {string} source Where they are from
 * @param {string[]} names Names of the skills
 * @returns {Promise<boolean>} Whether the user allows it
 */
async function askToAllow(source, names) {
    const title = names.length === 1 ? t`Allow the skill "${escapeHtml(names[0])}"?` : t`Allow these ${names.length} skills?`;
    const content = create('div', { class: 'skill_permission' },
        create('p', {}, t`From: ${source}`),
        names.length > 1 && create('p', {}, names.join(', ')),
        create('p', {}, t`A skill tells the model what to do, and somebody else wrote it. Only allow skills from a source you trust.`),
        create('p', { class: 'tools_quiet' }, t`You are asked only once, not again when you update.`));
    return await Popup.show.confirm(title, content.outerHTML, { okButton: t`Allow`, cancelButton: t`Don't allow` }) === POPUP_RESULT.AFFIRMATIVE;
}

/**
 * Creates the form in which the user writes a skill.
 * @param {(skills: Skill[]) => void} close Called when the form is done, with the saved skill
 * @param {Skill} [skill] The skill to change
 * @param {string} [instructions] Its instructions
 * @returns {HTMLFormElement} The form
 */
function createSkillEditor(close, skill = undefined, instructions = '') {
    const problem = create('p', { class: 'tools_problem', role: 'alert' });
    const submit = create('button', { type: 'submit', class: 'menu_button' }, t`Save`);
    const createText = (name, rows, placeholder, value) => create('textarea', { class: 'text_pole', id: `skill_${name}`, name, rows, placeholder }, value);
    const expand = create('i', { class: 'editor_maximize fa-solid fa-maximize right_menu_button', 'data-for': 'skill_instructions', title: t`Expand the editor` });
    const onSubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        problem.textContent = '';
        try {
            const { name, description, instructions } = Object.fromEntries(new FormData(form));
            close([await writeSkill({ id: skill?.id, name: String(name), description: String(description), instructions: String(instructions) })]);
        } catch (error) {
            problem.textContent = error.message;
            submit.disabled = false;
        }
    };
    const form = create('form', { class: 'tools_form', novalidate: true, onsubmit: onSubmit },
        create('h4', {}, skill ? t`Change "${skill.name}"` : t`Write a skill`),
        createField(t`Name`, createInput('name', skill?.name, { placeholder: 'campaign-journal', spellcheck: 'false' }), t`Lowercase letters, digits and hyphens.`),
        createField(t`Description`, createText('description', 2, t`Writes a journal of the adventure. Use it when the user asks for a journal or a recap.`, skill?.description), t`What it does, and when to use it. The model sees only this until it uses the skill.`),
        createField(create('span', { class: 'skill_expand' }, t`Instructions`, expand), createText('instructions', 10, t`Write from the view of the user's character, in the past tense. Keep it under 200 words.`, instructions), t`The model gets them when it uses the skill. Macros are not replaced.`),
        problem,
        create('div', { class: 'tools_actions' }, submit, createButton(t`Cancel`, () => close(skill ? [skill] : []), 'cancel')));
    return form;
}

/**
 * Creates the form that adds skills: first where they are, then which of them.
 * @param {(added: Skill[]) => void} close Called when the form is done, with the new skills
 * @returns {HTMLFormElement} The form
 */
export function createSkillForm(close) {
    /** @type {{token: string, skills: FoundSkill[], needsPermission: boolean, source: string}|null} */
    let found = null;
    const problem = create('p', { class: 'tools_problem', role: 'alert' });
    const address = createInput('address', '', { placeholder: 'https://github.com/…', spellcheck: 'false' });
    const places = t`A GitHub repository or a folder in it, a website that offers skills, or a ZIP file.`;
    const result = create('div', { class: 'tools_fields' });
    const submit = create('button', { type: 'submit', class: 'menu_button' }, t`Find skills`);
    const fileInput = create('input', { type: 'file', hidden: true, accept: '.zip,.skill,.gz,.tgz,.md', onchange: () => fileInput.files.length && find(fileInput.files[0]) });
    const upload = createButton(t`Upload a file`, () => fileInput.click());
    const writeOwn = createButton(t`Write your own`, () => {
        const editor = createSkillEditor(close);
        form.replaceWith(editor);
        editor.querySelector('input').focus();
    });
    const firstStep = create('div', { class: 'tools_fields' },
        createField(t`Where is the skill?`, address, areSkillFoldersAllowed() ? `${places} ${t`It can also be the full path of a folder on the computer that runs SillyTavern.`}` : places));

    const run = async action => {
        const buttons = [submit, upload, writeOwn];
        buttons.forEach(button => button.disabled = true);
        problem.textContent = '';
        try {
            await action();
        } catch (error) {
            problem.textContent = error.message;
        } finally {
            buttons.forEach(button => button.disabled = false);
            fileInput.value = '';
        }
    };
    const find = place => run(async () => {
        found = { ...await findSkills(place), source: place instanceof File ? place.name : place };
        firstStep.hidden = upload.hidden = writeOwn.hidden = true;
        submit.textContent = t`Add`;
        result.replaceChildren(
            ...createChoices(found.skills),
            ...(found.note ? [create('p', { class: 'tools_quiet' }, found.note)] : []),
            ...(found.needsPermission ? [] : [create('p', { class: 'tools_quiet' }, t`A skill tells the model what to do. Only add skills you trust.`)]));
        /** @type {HTMLElement} */ (result.querySelector('input:not(:disabled)') ?? submit).focus();
    });
    const add = () => run(async () => {
        const roots = new FormData(form).getAll('root').map(String);
        if (!roots.length) {
            throw new Error(t`Pick at least one skill.`);
        }
        const names = found.skills.filter(skill => roots.includes(skill.root)).map(skill => skill.name);
        const isAllowed = found.needsPermission && await askToAllow(found.source, names);
        if (found.needsPermission && !isAllowed) {
            return;
        }
        close(await addSkills(found.token, roots, isAllowed));
    });

    const form = create('form', {
        class: 'tools_form',
        novalidate: true,
        onsubmit: event => {
            event.preventDefault();
            found ? add() : find(address.value.trim());
        },
    },
    create('h4', {}, t`Add skill`),
    firstStep,
    result,
    problem,
    fileInput,
    create('div', { class: 'tools_actions' }, submit, upload, writeOwn, createButton(t`Cancel`, () => close([]), 'cancel')));
    return form;
}
