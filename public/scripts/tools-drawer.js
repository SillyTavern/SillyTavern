import { main_api } from '../script.js';
import { t } from './i18n.js';
import { getAppAddress } from './mcp-apps.js';
import { areLocalProgramsAllowed, deleteMcpConnection, finishMcpSignIn, getMcpRedirectUrl, getMcpStatus, refreshMcpTools, saveMcpConnection, showConnectionError, signOutOfMcp, startMcpSignIn } from './mcp.js';
import { oai_settings } from './openai.js';
import { Popup, POPUP_RESULT } from './popup.js';
import { power_user } from './power-user.js';
import { registerSkillCommand } from './skill-command.js';
import { getSkills, getSkillsPrompt, getSkillsToLookUp, isSkillLoaded, refreshSkills } from './skills.js';
import { createSkillDetails, createSkillForm, createSkillStatus } from './skills-panel.js';
import { getTokenCountAsync } from './tokenizers.js';
import { getPageRule, getSelectedToolsProfile, getToolAccess, getWebsiteAnswers, LINKED_FILES, setPageRule, setToolRule, setToolRules, toolEvents, TOOL_RULE, TOOL_STATE } from './tool-access.js';
import { createSourceMark } from './tool-call-display.js';
import { ToolManager } from './tool-calling.js';
import { getToolsToLookUp } from './tool-lookup.js';
import { changeToolState, getToolEntries, registerToolStateCommand } from './tool-entries.js';
import { create, createArea, createButton, createField, createIcon, createInput, createSelect } from './tools-ui.js';
import { createToolsProfile, deleteToolsProfile, findToolsProfile, isToolsProfileChanged, registerToolsProfileCommand, renameToolsProfile, selectToolsProfile, updateToolsProfile } from './tools-profiles.js';
import { escapeHtml } from './utils.js';

/** @typedef {import('./mcp.js').McpConnection} McpConnection */
/** @typedef {import('./tool-entries.js').ToolEntry} ToolEntry */
/** @typedef {import('./tool-entries.js').ToolRow} ToolRow */

const getStateLabels = () => ({ [TOOL_STATE.ALWAYS]: t`Always on`, [TOOL_STATE.DEMAND]: t`On demand`, [TOOL_STATE.OFF]: t`Off` });
const getRuleLabels = () => ({ [TOOL_RULE.FREE]: t`Always allow`, [TOOL_RULE.ASK]: t`Ask first`, [TOOL_RULE.BLOCKED]: t`Off` });

const getPageRuleLabels = () => ({ [TOOL_RULE.FREE]: t`Always allow`, [TOOL_RULE.ASK]: t`Ask once per website`, [TOOL_RULE.BLOCKED]: t`Block` });

const getLoginLabels = () => ({ auto: t`Automatic`, key: t`Key`, client: t`Client ID and secret` });

/** Shown when the tools of an entry have different rules. */
const MIXED = 'mixed';

const openEntries = new Set();
let search = '';
/** @type {{root: HTMLElement, useTools: HTMLInputElement, totals: HTMLElement, profile: HTMLElement, form: HTMLElement, list: HTMLElement}} */
let elements;
let totalsRun = 0;

/**
 * Moves the focus to the control with a key, if it is there.
 * @param {string} key Key of the control
 */
function focusControl(key) {
    /** @type {NodeListOf<HTMLElement>} */
    const controls = elements.root.querySelectorAll('[data-key]');
    [...controls].find(control => control.dataset.key === key)?.focus({ preventScroll: true });
}

/**
 * @param {ToolEntry} entry The entry
 * @param {ToolRow} tool The tool
 * @returns {HTMLElement} Select for how the tool may run
 */
function createRuleSelect(entry, tool) {
    return createSelect(getRuleLabels(), tool.rule, t`Permission for ${tool.title}`, `rule ${entry.id} ${tool.tool}`, rule => setToolRule(entry.id, tool.tool, rule));
}

/**
 * Creates the row that changes all tools of an entry at once.
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement} The row
 */
function createAllToolsRow(entry) {
    const rules = new Set(entry.tools.map(tool => tool.rule));
    const isMixed = rules.size > 1;
    const options = { ...(isMixed && { [MIXED]: t`Mixed` }), ...getRuleLabels() };
    const select = createSelect(options, isMixed ? MIXED : [...rules][0], t`Permission for all tools of ${entry.title}`, `rules ${entry.id}`,
        rule => setToolRules(entry.id, entry.tools.map(tool => tool.tool), rule));
    select.options[0].disabled = isMixed;
    return create('div', { class: 'tools_all' }, createRow(t`All tools`, '', select));
}

/**
 * @param {McpConnection} connection The connection
 * @param {{needsLogin?: boolean}|null} error Why it cannot be used
 * @returns {boolean} Whether the user can solve the problem by signing in
 */
const canSignIn = (connection, error) => connection.auth?.mode === 'auto' && !!error?.needsLogin;

/**
 * Some servers list their tools without a login, for example those of Google. Who entered the client ID of an own app wants to sign in right away.
 * @param {McpConnection} connection The connection
 * @returns {boolean} Whether the sign-in is offered although the server did not ask for it yet
 */
const canSignInEarly = connection => connection.auth?.mode === 'auto' && !!connection.auth.clientId && !connection.isSignedIn;

/**
 * Opens the page of a server where the user signs in. The connection is loaded again when the user comes back.
 * @param {McpConnection} connection The connection
 */
async function signIn(connection) {
    // Opened before the request, browsers block windows that do not open right after a click
    const page = window.open('about:blank', '_blank');
    try {
        const { url, needsAddress } = await startMcpSignIn(connection.id);
        if (page) {
            // The page of the server gets no access to SillyTavern
            page.opener = null;
            page.location.replace(url);
        }
        const title = t`Sign in to "${escapeHtml(connection.name)}"`;
        const link = `<p><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${t`Open the sign-in page`}</a></p>`;
        if (needsAddress) {
            const address = await Popup.show.input(title, `${link}<p>${t`The last page fails to load on this device. Copy its full address and paste it here.`}</p>`);
            address && await finishMcpSignIn(address);
        } else if (!page) {
            await Popup.show.text(title, link);
        }
    } catch (error) {
        page?.close();
        showConnectionError(connection, error);
    }
}

/**
 * Creates the short text next to the name of a connection.
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement|null} The text
 */
function createStatusText(entry) {
    const { error, isLoading } = getMcpStatus(entry.id);
    if (entry.state === TOOL_STATE.OFF) {
        return null;
    }
    if (error) {
        return create('span', { class: 'tools_problem' }, canSignIn(entry.connection, error) ? t`Sign-in needed` : error.needsLogin ? t`Login failed` : t`Not connected`);
    }
    const usable = entry.tools.filter(tool => tool.rule !== TOOL_RULE.BLOCKED).length;
    return create('span', { class: 'tools_quiet' }, isLoading ? t`Connecting…` : usable === 1 ? t`1 tool` : t`${usable} tools`);
}

/**
 * Creates what an opened connection shows.
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement[]} Content
 */
function createConnectionDetails(entry) {
    const { connection } = entry;
    const { error, isLoading, hasFiles } = getMcpStatus(entry.id);
    const { rule: fileRule } = getToolAccess('', { id: entry.id, name: connection.name, tool: LINKED_FILES, target: connection.target });
    const isOff = entry.state === TOOL_STATE.OFF;
    const remove = async () => {
        const answer = await Popup.show.confirm(t`Remove "${escapeHtml(connection.name)}"?`, t`The address, login and tool settings will be deleted.`);
        if (answer === POPUP_RESULT.AFFIRMATIVE) {
            await deleteMcpConnection(entry.id).catch(error => showConnectionError(connection, error));
        }
    };
    const answers = Object.entries(getWebsiteAnswers(entry.id));
    const getWebsites = isAllowed => answers.filter(([, answer]) => answer === isAllowed).map(([website]) => website).join(', ');
    return [
        create('p', { class: 'tools_where' }, connection.type === 'stdio' ? [connection.command, ...connection.args].join(' ') : connection.url),
        error && create('p', { class: 'tools_problem tools_error' }, error.message),
        isOff && create('p', { class: 'tools_quiet' }, t`Turn on to load the tools.`),
        entry.tools.length > 1 && createAllToolsRow(entry),
        ...entry.tools.map(tool => createToolRow(entry, tool)),
        // Also without such files if it was changed, so that it can be changed back
        (hasFiles || fileRule !== TOOL_RULE.ASK) && createRow(
            t`Linked files`,
            t`Files that the results of these tools link to`,
            createSelect(getRuleLabels(), fileRule, t`Permission for linked files: ${connection.name}`, `files ${entry.id}`, rule => setToolRule(entry.id, LINKED_FILES, rule))),
        getMcpStatus(entry.id).tools.some(getAppAddress) && createRow(
            t`Load from other websites`,
            t`Applies to the pages of this server`,
            createSelect(getPageRuleLabels(), getPageRule(entry.id), t`Load from other websites: ${connection.name}`, `pages ${entry.id}`, rule => setPageRule(entry.id, rule))),
        answers.length > 0 && createRow(
            t`Saved answers`,
            [getWebsites(true) && t`Allowed: ${getWebsites(true)}`, getWebsites(false) && t`Not allowed: ${getWebsites(false)}`].filter(Boolean).join(' · '),
            createButton(t`Reset`, () => setPageRule(entry.id, TOOL_RULE.ASK), `websites ${entry.id}`)),
        create('div', { class: 'tools_actions' },
            !isOff && !isLoading && (canSignIn(connection, error) || canSignInEarly(connection)) && createButton(t`Sign in`, () => signIn(connection), `login ${entry.id}`),
            !isOff && !isLoading && createButton(error ? t`Try again` : t`Refresh tools`, () => changeToolState(entry, entry.state), `refresh ${entry.id}`),
            !error && connection.isSignedIn && createButton(t`Sign out`, () => signOutOfMcp(entry.id).catch(error => showConnectionError(connection, error)), `login ${entry.id}`),
            createButton(t`Edit`, () => showForm(connection), `edit ${entry.id}`),
            !connection.extension && createButton(t`Remove`, remove, `remove ${entry.id}`)),
    ].filter(Boolean);
}

/**
 * @param {string} title What it is
 * @param {string} about More about it
 * @param {HTMLElement} control Control that changes it
 * @returns {HTMLElement} The row
 */
function createRow(title, about, control) {
    return create('div', { class: 'tools_tool' },
        create('div', { class: 'tools_tool_text' },
            create('div', {}, title),
            about && create('div', { class: 'tools_quiet tools_about', title: about }, about)),
        control);
}

/**
 * @param {ToolEntry} entry The entry
 * @param {ToolRow} tool The tool
 * @returns {HTMLElement} What the tool does, and how it may run
 */
const createToolRow = (entry, tool) => createRow(tool.title, tool.about, createRuleSelect(entry, tool));

/**
 * Creates what an opened entry shows.
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement[]} Content
 */
function createDetails(entry) {
    if (entry.connection) {
        return createConnectionDetails(entry);
    }
    if (entry.skill) {
        const { about, actions } = createSkillDetails(entry, showSkillForm, closeSkillForm);
        return [...about, ...entry.tools.map(tool => createToolRow(entry, tool)), actions];
    }
    const [tool] = entry.tools;
    return [create('div', { class: 'tools_tool' }, create('div', { class: 'tools_tool_text' }, tool.about), createRuleSelect(entry, tool))];
}

/**
 * Creates what is next to the name of an entry: its status and where it is from.
 * @param {ToolEntry} entry The entry
 * @returns {(HTMLElement|null)[]} Content
 */
function createMeta(entry) {
    return [entry.connection ? createStatusText(entry) : entry.skill ? createSkillStatus(entry) : null, createOriginMark(entry)];
}

/**
 * Creates the mark that tells where an entry is from, like the one for slash commands and macros.
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement} The mark
 */
function createOriginMark({ extension, connection, skill }) {
    if (extension) {
        return createSourceMark(extension);
    }
    const isAdded = !!(connection || skill);
    const label = isAdded ? t`Added manually` : t`Core`;
    return create('span', { class: 'tool_call_source', title: label, role: 'img', 'aria-label': label },
        isAdded ? createIcon('fa-user') : create('img', { class: 'tools_image', src: 'favicon.ico', alt: '' }));
}

/**
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement} Its icon
 */
function createEntryIcon({ icon, image }) {
    const fallback = createIcon(icon);
    return image ? create('img', { class: 'tools_image', src: image, alt: '', onerror: event => event.target.replaceWith(fallback) }) : fallback;
}

/**
 * Creates one entry of the list.
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement} The entry
 */
function createEntry(entry) {
    const isOpen = openEntries.has(entry.id);
    const details = create('div', { class: 'tools_fold_content', inert: !isOpen }, ...createDetails(entry));
    const onToggle = () => {
        const open = !openEntries.has(entry.id);
        open ? openEntries.add(entry.id) : openEntries.delete(entry.id);
        toggle.setAttribute('aria-expanded', String(open));
        details.inert = !open;
    };
    const toggle = create('button', { type: 'button', class: 'tools_toggle', 'aria-expanded': String(isOpen), 'data-key': `toggle ${entry.id}`, onclick: onToggle },
        createIcon('fa-chevron-right tools_chevron'),
        createEntryIcon(entry),
        create('span', { class: 'tools_label' },
            create('span', { class: 'tools_name' }, entry.title),
            create('span', { class: 'tools_meta' }, ...createMeta(entry))));

    return create('div', { class: 'tools_entry', 'data-state': entry.state },
        create('div', { class: 'tools_entry_head' },
            toggle,
            createSelect(getStateLabels(), entry.state, t`State of ${entry.title}`, `state ${entry.id}`, state => changeToolState(entry, state))),
        create('div', { class: 'tools_fold' }, details));
}

/**
 * Creates a part of the list with its title.
 * @param {string} title Title
 * @param {ToolEntry[]} entries Entries to show
 * @param {string} emptyText Shown when there is nothing yet
 * @param {HTMLElement|null} [button] Button next to the title
 * @returns {HTMLElement|null} The section, or null if the search found nothing in it
 */
function createSection(title, entries, emptyText, button = null) {
    if (!entries.length && search) {
        return null;
    }
    return create('section', {},
        create('div', { class: 'tools_section_head' }, create('h4', {}, title), button),
        ...entries.map(createEntry),
        !entries.length && create('p', { class: 'tools_quiet' }, emptyText));
}

/**
 * Asks for the name of a tools profile.
 * @param {string} title What the name is for
 * @param {string} current Name to start with
 * @param {(name: string) => void} action What to do with the name
 */
async function askForName(title, current, action) {
    const name = await Popup.show.input(title, null, current);
    if (name === null) {
        return;
    }
    try {
        action(name);
    } catch (error) {
        toastr.error(error.message);
    }
}

/**
 * Creates the line with the tools profiles.
 * @returns {HTMLElement[]} Content
 */
function createProfileLine() {
    const profile = getSelectedToolsProfile();
    const options = { '': t`None`, ...Object.fromEntries(power_user.tools.profiles.map(({ id, name }) => [id, name])) };
    const createAction = (icon, label, key, onclick) => create('button', { type: 'button', class: 'menu_button', title: label, 'aria-label': label, 'data-key': key, onclick }, createIcon(icon));
    const remove = async () => {
        const answer = await Popup.show.confirm(t`Delete the tools profile "${escapeHtml(profile.name)}"?`, t`This action cannot be undone.`);
        answer === POPUP_RESULT.AFFIRMATIVE && deleteToolsProfile(profile);
    };
    return [
        create('label', { class: 'tools_profile_pick' }, create('span', {}, t`Tools profile`), createSelect(options, profile?.id ?? '', t`Tools profile`, 'profile', id => selectToolsProfile(findToolsProfile(id) ?? null))),
        create('div', { class: 'tools_profile_actions' },
            createAction('fa-file-circle-plus', t`Save as a new tools profile`, 'profile new', () => askForName(t`Name of the new tools profile`, '', createToolsProfile)),
            profile && createAction('fa-pencil', t`Rename the tools profile`, 'profile rename', () => askForName(t`New name of the tools profile`, profile.name, name => renameToolsProfile(profile, name))),
            profile && createAction('fa-trash-can', t`Delete the tools profile`, 'profile delete', remove)),
        profile && isToolsProfileChanged(profile) && create('div', { class: 'tools_profile_note', role: 'status' },
            create('span', {}, t`Unsaved changes`),
            createButton(t`Save`, () => updateToolsProfile(profile), 'profile save'),
            createButton(t`Undo`, () => selectToolsProfile(profile), 'profile undo')),
    ].filter(Boolean);
}

/** Draws everything that can change. The focus stays where it is. */
function draw() {
    const focused = document.activeElement;
    const focusKey = focused instanceof HTMLElement && elements.root.contains(focused) ? focused.dataset.key : null;
    elements.profile.replaceChildren(...createProfileLine());
    const entries = getToolEntries().filter(entry => [entry.title, entry.skill?.description, entry.extension?.name, ...entry.tools.flatMap(tool => [tool.title, tool.tool])]
        .join(' ').toLowerCase().includes(search.toLowerCase()));
    const addButton = create('button', { type: 'button', class: 'menu_button', 'data-key': 'add', onclick: () => showForm() }, createIcon('fa-plus'), t`Add connection`);
    const addSkillButton = create('button', { type: 'button', class: 'menu_button', 'data-key': 'add skill', onclick: () => showSkillForm(createSkillForm(closeSkillForm)) }, createIcon('fa-plus'), t`Add skill`);

    elements.useTools.checked = oai_settings.function_calling;
    elements.list.classList.toggle('tools_disabled', !oai_settings.function_calling);
    elements.list.replaceChildren(...[
        createSection(t`Connections`, entries.filter(entry => entry.connection), t`MCP servers provide tools for the model.`, addButton),
        createSection(t`Skills`, entries.filter(entry => entry.skill), t`Skills are instructions that the model loads when needed.`, addSkillButton),
        createSection(t`Tools`, entries.filter(entry => !entry.connection && !entry.skill), t`No tools from extensions.`),
        !entries.length && search && create('p', { class: 'tools_quiet' }, t`No results for "${search}".`),
    ].filter(Boolean));
    focusKey && focusControl(focusKey);
    drawTotals();
}

/**
 * Describes how much the tools add to every message.
 * @returns {Promise<string>} Text for the user
 */
async function getTotalsText() {
    if (!oai_settings.function_calling) {
        return t`No tools are sent to the model.`;
    }
    if (main_api !== 'openai') {
        return t`Tools require a Chat Completion API.`;
    }
    if (!ToolManager.isToolCallingSupported()) {
        return t`The current model or its settings do not support tools.`;
    }
    const offered = [];
    for (const tool of ToolManager.tools) {
        if (await tool.isOffered()) {
            offered.push(tool.toFunctionOpenAI());
        }
    }
    if (!offered.length) {
        return t`No tools are sent to the model.`;
    }
    const tokens = (await getTokenCountAsync(JSON.stringify(offered))).toLocaleString();
    const now = offered.length === 1
        ? t`1 tool sent with each request, about ${tokens} tokens.`
        : t`${offered.length} tools sent with each request, about ${tokens} tokens.`;
    const more = (await getToolsToLookUp()).length + getSkillsToLookUp().length;
    return more ? `${now} ${t`${more} more on demand.`}` : now;
}

/** Updates the text with the totals. A slower, older count does not replace a newer one. */
async function drawTotals() {
    const run = ++totalsRun;
    const { length: skills } = getSkills().filter(isSkillLoaded);
    const prompt = getSkillsPrompt();
    const tokens = prompt && (await getTokenCountAsync(prompt)).toLocaleString();
    const skillsText = !prompt ? '' : skills === 1 ? t`1 skill in use, about ${tokens} tokens.` : t`${skills} skills in use, about ${tokens} tokens.`;
    const text = [await getTotalsText(), skillsText].filter(Boolean).join(' ');
    if (run === totalsRun && elements.totals.textContent !== text) {
        elements.totals.textContent = text;
    }
}

/**
 * Creates the fields that depend on the kind of connection.
 * @param {McpConnection|null} connection The connection to change
 * @returns {{http: HTMLElement, stdio: HTMLElement}} Fields by kind
 */
function createKindFields(connection) {
    const getNames = (names, separator) => (names ?? []).map(name => name + separator);
    return {
        http: create('div', { class: 'tools_fields' },
            createField(t`Address`, createInput('url', connection?.url, { placeholder: 'https://example.com/mcp', inputmode: 'url', readonly: !!connection?.extension }), connection?.extension && t`Defined by the extension.`),
            ...createLoginFields(connection, getNames(connection?.headers, ':'))),
        stdio: create('div', { class: 'tools_fields' },
            create('p', { class: 'tools_quiet' }, t`Runs a program on the SillyTavern server. Only add programs you trust.`),
            createField(t`Program`, createInput('command', connection?.command, { placeholder: 'npx' })),
            createField(t`Arguments, one per line`, createArea('args', connection?.args ?? [], '-y\nsome-mcp-server')),
            createField(t`Working directory`, createInput('cwd', connection?.cwd), t`Optional`),
            createField(t`Environment variables, one per line`, createArea('env', getNames(connection?.env, '='), 'API_KEY=…'), t`Leave a value empty to keep the saved one.`)),
    };
}

/**
 * Creates the fields for the login to a server.
 * @param {McpConnection|null} connection The connection to change
 * @param {string[]} headers Lines with the names of the stored headers
 * @returns {HTMLElement[]} Fields
 */
function createLoginFields(connection, headers) {
    const { mode = 'auto', clientId = '', scope = '' } = connection?.auth ?? {};
    const getSecretAttributes = isSaved => ({ type: 'password', autocomplete: 'new-password', placeholder: isSaved ? t`Saved. Leave empty to keep.` : '' });
    const hint = create('span', { class: 'tools_quiet' });
    const hints = {
        auto: t`Sign in with the browser if the server requires it.`,
        key: t`API key or token. Use {key} in the address to insert it there.`,
        client: t`OAuth client credentials. The secret can also be a private key.`,
    };
    const key = createField(t`Key`, createInput('key', '', getSecretAttributes(connection?.hasKey)));
    const app = create('div', { class: 'tools_fields' },
        createField(t`Client ID`, createInput('clientId', clientId)),
        createField(t`Client secret`, createInput('clientSecret', '', getSecretAttributes(connection?.hasClientSecret))));
    const appHint = create('p', { class: 'tools_quiet' }, t`Required if the server does not register apps automatically. Redirect address: ${getMcpRedirectUrl()}`);
    const scopeField = createField(t`Scope`, createInput('scope', scope), t`OAuth scope, if the server requires one`);
    const main = create('div', { class: 'tools_fields' });
    const more = create('div', { class: 'tools_fields' });

    const showMode = value => {
        hint.textContent = hints[value];
        main.replaceChildren(...{ auto: [], key: [key], client: [app] }[value]);
        more.replaceChildren(
            ...{ auto: [app, appHint, scopeField], key: [], client: [scopeField] }[value],
            headersField);
    };
    const headersField = createField(t`Headers, one per line`, createArea('headers', headers, 'X-Team: …'), t`Sent with every request. Leave a value empty to keep the saved one.`);
    const login = createSelect(getLoginLabels(), mode, t`Login`, 'login', showMode);
    login.name = 'login';
    showMode(mode);
    return [
        create('label', { class: 'tools_field' }, create('span', {}, t`Login`), login, hint),
        main,
        create('details', { open: !!(headers.length || scope || (mode === 'auto' && clientId)) }, create('summary', {}, t`More options`), more),
    ];
}

/**
 * Closes a form for skills and shows its result.
 * @param {import('./skills.js').Skill[]} changed Skills that were added or changed
 */
function closeSkillForm(changed) {
    elements.form.replaceChildren();
    changed.length === 1 && openEntries.add(`skill:${changed[0].id}`);
    draw();
    focusControl(changed.length ? `toggle skill:${changed[0].id}` : 'add skill');
}

/**
 * Shows a form to add or change skills.
 * @param {HTMLFormElement} form The form
 */
function showSkillForm(form) {
    elements.form.replaceChildren(form);
    form.scrollIntoView({ block: 'nearest' });
    form.querySelector('input').focus();
}

/**
 * Shows the form to add or change a connection.
 * @param {McpConnection|null} connection The connection to change
 */
function showForm(connection = null) {
    let type = connection?.type ?? 'http';
    const fields = createKindFields(connection);
    const showType = value => {
        type = value;
        Object.entries(fields).forEach(([name, element]) => element.hidden = name !== value);
    };
    const kind = !connection && areLocalProgramsAllowed()
        && createField(t`Type`, createSelect({ http: t`Web address`, stdio: t`Program on the server` }, type, t`Connection type`, 'kind', showType));
    const problem = create('p', { class: 'tools_problem', role: 'alert' });
    const submit = create('button', { type: 'submit', class: 'menu_button' }, connection ? t`Save` : t`Connect`);
    const close = () => {
        elements.form.replaceChildren();
        focusControl(connection ? `edit ${connection.id}` : 'add');
    };
    const onSubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        problem.textContent = '';
        try {
            const saved = await saveMcpConnection({ id: connection?.id, type, ...readForm(new FormData(form), type, connection) });
            close();
            openEntries.add(saved.id);
            // The button to sign in is right there, an error message would only be in the way
            await refreshMcpTools(saved.id).catch(error => canSignIn(saved, error) || showConnectionError(saved, error));
        } catch (error) {
            problem.textContent = error.message;
            submit.disabled = false;
        }
    };

    const form = create('form', { class: 'tools_form', novalidate: true, onsubmit: onSubmit },
        create('h4', {}, connection ? t`Edit "${connection.name}"` : t`Add connection`),
        kind,
        fields.http,
        fields.stdio,
        !connection?.extension && createField(t`Name`, createInput('name', connection?.name, { placeholder: t`Optional` })),
        problem,
        create('div', { class: 'tools_actions' }, submit, createButton(t`Cancel`, close, 'cancel')));
    showType(type);
    elements.form.replaceChildren(form);
    form.scrollIntoView({ block: 'nearest' });
    /** @type {HTMLElement} */ (form.querySelector(type === 'stdio' ? '[name="command"]' : '[name="url"]:not([readonly]), [name="key"]') ?? submit).focus();
}

/**
 * Reads the form.
 * @param {FormData} data Values of the form
 * @param {string} type Kind of connection
 * @param {McpConnection|null} connection The connection that is changed
 * @returns {object} What to save
 */
function readForm(data, type, connection) {
    const get = name => String(data.get(name) ?? '').trim();
    const getLines = name => String(data.get(name) ?? '').split(/\r?\n/).filter(line => line.trim());
    // Values by name. A stored value is not shown, so it stays when its line has no value.
    const getSecretValues = (field, separator, saved = []) => Object.fromEntries(getLines(field).map(line => {
        const [name, ...rest] = line.split(separator);
        const value = rest.join(separator).replace(/^ /, '');
        return [name.trim(), value || (saved.includes(name.trim()) ? null : '')];
    }));

    if (type === 'stdio') {
        const command = get('command');
        return { name: get('name') || command.split(/[\\/]/).pop(), command, args: getLines('args'), cwd: get('cwd'), env: getSecretValues('env', '=', connection?.env) };
    }

    const url = get('url');
    return {
        name: get('name') || (URL.canParse(url) ? new URL(url).hostname : t`MCP server`),
        url,
        auth: { mode: get('login'), clientId: get('clientId'), scope: get('scope') },
        key: get('key'),
        clientSecret: get('clientSecret'),
        headers: getSecretValues('headers', ':', connection?.headers),
    };
}

/** Creates the drawer with the connections and the tools. */
export function initToolsDrawer() {
    const useTools = create('input', {
        type: 'checkbox',
        // The setting belongs to the chat completion preset, so it is changed there
        onchange: () => {
            $('#openai_function_calling').prop('checked', useTools.checked).trigger('input');
            draw();
        },
    });
    const searchInput = create('input', {
        class: 'text_pole', type: 'search', placeholder: t`Search tools and skills`, 'aria-label': t`Search tools and skills`,
        oninput: () => {
            search = searchInput.value.trim();
            draw();
        },
    });
    elements = {
        root: document.getElementById('tools_drawer'),
        useTools,
        totals: create('p', { class: 'tools_totals', role: 'status' }),
        profile: create('div', { class: 'tools_profile' }),
        form: create('div'),
        list: create('div'),
    };
    elements.root.append(
        create('div', { class: 'tools_head' }, create('h3', {}, t`Tools`), create('label', { class: 'checkbox_label' }, useTools, create('span', {}, t`Enable function calling`))),
        elements.totals,
        elements.profile,
        searchInput,
        elements.form,
        elements.list,
    );

    document.querySelector('#tools-settings-button .drawer-toggle').addEventListener('click', () => {
        draw();
        // Skills can also be put into their folder by hand
        refreshSkills().catch(error => console.error('[Skills] Could not load the skills:', error));
    });
    // A redraw while a button is pressed would replace the button, and the click would be lost. So it waits for the release.
    let isPressed = false;
    let isDrawDue = false;
    const drawIfVisible = () => {
        isDrawDue = isPressed;
        !isPressed && elements.root.parentElement.classList.contains('openDrawer') && draw();
    };
    const onRelease = () => {
        isPressed = false;
        isDrawDue && setTimeout(drawIfVisible);
    };
    elements.root.addEventListener('pointerdown', () => { isPressed = true; });
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', onRelease);
    toolEvents.addEventListener('change', drawIfVisible);
    registerToolStateCommand();
    registerToolsProfileCommand();
    registerSkillCommand();
}
