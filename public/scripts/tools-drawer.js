import { main_api } from '../script.js';
import { t } from './i18n.js';
import { areLocalProgramsAllowed, deleteMcpConnection, getMcpConnections, getMcpStatus, mcpEvents, refreshMcpTools, saveMcpConnection, showConnectionError } from './mcp.js';
import { oai_settings } from './openai.js';
import { Popup, POPUP_RESULT } from './popup.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { enumTypes, SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { getTokenCountAsync } from './tokenizers.js';
import { getToolAccess, setToolRule, setToolState, TOOL_RULE, TOOL_STATE } from './tool-access.js';
import { createSourceMark } from './tool-call-display.js';
import { ToolManager } from './tool-calling.js';

/** @typedef {import('./mcp.js').McpConnection} McpConnection */

/**
 * @typedef {object} ToolRow A single tool in an opened entry.
 * @property {string} tool Name of the tool in its entry
 * @property {string} title Name shown to the user
 * @property {string} about What the tool does
 * @property {string} rule One of TOOL_RULE
 */

/**
 * @typedef {object} ToolEntry An entry of the list: a connection with all its tools, or a tool of an extension.
 * @property {string} id Id of the entry
 * @property {string} title Name shown to the user
 * @property {string} icon Font Awesome icon name
 * @property {string} state One of TOOL_STATE
 * @property {ToolRow[]} tools Tools of the entry
 * @property {McpConnection} [connection] The connection
 * @property {import('./utils.js').ExtensionSource?} [extension] The extension that added the tool
 */

const getStateLabels = () => ({ [TOOL_STATE.ALWAYS]: t`Always on`, [TOOL_STATE.OFF]: t`Off` });
const getRuleLabels = () => ({ [TOOL_RULE.FREE]: t`Runs freely`, [TOOL_RULE.ASK]: t`Asks first`, [TOOL_RULE.BLOCKED]: t`Blocked` });

const openEntries = new Set();
let search = '';
/** @type {{root: HTMLElement, useTools: HTMLInputElement, totals: HTMLElement, form: HTMLElement, list: HTMLElement}} */
let elements;
let totalsRun = 0;

/**
 * Creates an element. All texts are added as text, never as HTML.
 * @param {string} tag Tag name
 * @param {Record<string, any>} [attributes] Attributes, and event listeners that start with "on"
 * @param {...(Node|string|null|false|undefined)} children Content
 * @returns {any} The element
 */
function create(tag, attributes = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
        if (name.startsWith('on')) {
            element.addEventListener(name.slice(2), value);
        } else if (value !== undefined && value !== null && value !== false) {
            element.setAttribute(name, value === true ? '' : value);
        }
    }
    element.append(...children.filter(Boolean));
    return element;
}

const createIcon = name => create('i', { class: `fa-solid fa-fw ${name}`, 'aria-hidden': 'true' });
const createButton = (label, onclick, key) => create('button', { type: 'button', class: 'menu_button', 'data-key': key, onclick }, label);

/**
 * Creates a select for one of a few values.
 * @param {Record<string, string>} options Labels by value
 * @param {string} value Current value
 * @param {string} label What is chosen, for screen readers
 * @param {string} key Identifies the select when the list is drawn again
 * @param {(value: string) => void} onchange Called with the new value
 * @returns {HTMLSelectElement} The select
 */
function createSelect(options, value, label, key, onchange) {
    return create('select', { class: 'text_pole tools_select', 'aria-label': label, 'data-value': value, 'data-key': key, onchange: event => onchange(event.target.value) },
        ...Object.entries(options).map(([name, text]) => create('option', { value: name, selected: name === value }, text)));
}

/**
 * Moves the focus to the control with a key, if it is there.
 * @param {string} key Key of the control
 */
function focusControl(key) {
    /** @type {NodeListOf<HTMLElement>} */
    const controls = elements.list.querySelectorAll('[data-key]');
    [...controls].find(control => control.dataset.key === key)?.focus({ preventScroll: true });
}

/**
 * Gets everything that can be listed.
 * @returns {ToolEntry[]} Connections first, then the tools of extensions
 */
function getEntries() {
    const connections = getMcpConnections().map(connection => {
        const getAccess = tool => getToolAccess('', { id: connection.id, name: connection.name, tool });
        return {
            id: connection.id,
            title: connection.name,
            icon: connection.type === 'stdio' ? 'fa-terminal' : 'fa-globe',
            state: getAccess('').state,
            tools: getMcpStatus(connection.id).tools.map(({ name, title, description }) => ({ tool: name, title: title || name, about: description ?? '', rule: getAccess(name).rule })),
            connection,
        };
    });
    const tools = ToolManager.tools.filter(tool => !tool.connection).map(tool => {
        const { entry, state, rule } = tool.access;
        const title = tool.displayName || tool.name;
        return { id: entry, title, icon: 'fa-wrench', state, extension: tool.extension, tools: [{ tool: tool.name, title, about: tool.description ?? '', rule }] };
    });
    return [...connections, ...tools];
}

/**
 * Changes when the model gets the tools of an entry.
 * @param {ToolEntry} entry The entry
 * @param {string} state One of TOOL_STATE
 */
async function changeState(entry, state) {
    setToolState(entry.id, state);
    drawList();
    if (entry.connection) {
        await refreshMcpTools(entry.id).catch(error => showConnectionError(entry.connection, error));
    }
}

/**
 * @param {ToolEntry} entry The entry
 * @param {ToolRow} tool The tool
 * @returns {HTMLElement} Select for how the tool may run
 */
function createRuleSelect(entry, tool) {
    return createSelect(getRuleLabels(), tool.rule, t`How ${tool.title} may run`, `rule ${entry.id} ${tool.tool}`, rule => {
        setToolRule(entry.id, tool.tool, rule);
        drawList();
    });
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
        return create('span', { class: 'tools_problem' }, error.needsLogin ? t`Login not accepted` : t`Not connected`);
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
    const { error, isLoading } = getMcpStatus(entry.id);
    const isOff = entry.state === TOOL_STATE.OFF;
    const remove = async () => {
        const answer = await Popup.show.confirm(t`Remove "${connection.name}"?`, t`Its address, key and tool settings are deleted.`);
        if (answer === POPUP_RESULT.AFFIRMATIVE) {
            await deleteMcpConnection(entry.id).catch(error => showConnectionError(connection, error));
        }
    };
    return [
        create('p', { class: 'tools_where' }, connection.type === 'stdio' ? [connection.command, ...connection.args].join(' ') : connection.url),
        error && create('p', { class: 'tools_problem tools_error' }, error.message),
        isOff && create('p', { class: 'tools_quiet' }, t`Turn it on to see its tools.`),
        ...entry.tools.map(tool => create('div', { class: 'tools_tool' },
            create('div', { class: 'tools_tool_text' },
                create('div', {}, tool.title),
                tool.about && create('div', { class: 'tools_quiet tools_about', title: tool.about }, tool.about)),
            createRuleSelect(entry, tool))),
        create('div', { class: 'tools_actions' },
            !isOff && !isLoading && createButton(error ? t`Try again` : t`Refresh tools`, () => changeState(entry, entry.state), `refresh ${entry.id}`),
            createButton(t`Edit`, () => showForm(connection), `edit ${entry.id}`),
            createButton(t`Remove`, remove, `remove ${entry.id}`)),
    ].filter(Boolean);
}

/**
 * Creates one entry of the list.
 * @param {ToolEntry} entry The entry
 * @returns {HTMLElement} The entry
 */
function createEntry(entry) {
    const [tool] = entry.tools;
    const isOpen = openEntries.has(entry.id);
    const details = create('div', { class: 'tools_fold_content', inert: !isOpen }, ...(entry.connection
        ? createConnectionDetails(entry)
        : [create('div', { class: 'tools_tool' }, create('div', { class: 'tools_tool_text' }, tool.about), createRuleSelect(entry, tool))]));
    const onToggle = () => {
        const open = !openEntries.has(entry.id);
        open ? openEntries.add(entry.id) : openEntries.delete(entry.id);
        toggle.setAttribute('aria-expanded', String(open));
        details.inert = !open;
    };
    const toggle = create('button', { type: 'button', class: 'tools_toggle', 'aria-expanded': String(isOpen), 'data-key': `toggle ${entry.id}`, onclick: onToggle },
        createIcon('fa-chevron-right tools_chevron'),
        createIcon(entry.icon),
        create('span', { class: 'tools_label' },
            create('span', { class: 'tools_name' }, entry.title),
            create('span', { class: 'tools_meta' }, entry.connection ? createStatusText(entry) : createSourceMark(entry.extension))));

    return create('div', { class: 'tools_entry', 'data-state': entry.state },
        create('div', { class: 'tools_entry_head' },
            toggle,
            createSelect(getStateLabels(), entry.state, t`When ${entry.title} is active`, `state ${entry.id}`, state => changeState(entry, state))),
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

/** Draws the list again. The focus stays where it is. */
function drawList() {
    const focused = document.activeElement;
    const focusKey = focused instanceof HTMLElement && elements.list.contains(focused) ? focused.dataset.key : null;
    const entries = getEntries().filter(entry => [entry.title, entry.extension?.name, ...entry.tools.flatMap(tool => [tool.title, tool.tool])]
        .join(' ').toLowerCase().includes(search.toLowerCase()));
    const addButton = create('button', { type: 'button', class: 'menu_button', 'data-key': 'add', onclick: () => showForm() }, createIcon('fa-plus'), t`Add connection`);

    elements.useTools.checked = oai_settings.function_calling;
    elements.list.classList.toggle('tools_disabled', !oai_settings.function_calling);
    elements.list.replaceChildren(...[
        createSection(t`Connections`, entries.filter(entry => entry.connection), t`Connect to an MCP server to give the model its tools.`, addButton),
        createSection(t`Tools`, entries.filter(entry => !entry.connection), t`Extensions can add tools here.`),
        !entries.length && search && create('p', { class: 'tools_quiet' }, t`Nothing matches "${search}".`),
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
        return t`The model gets no tools.`;
    }
    if (main_api !== 'openai') {
        return t`Tools only work with Chat Completion.`;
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
        return t`The model gets no tools.`;
    }
    const tokens = (await getTokenCountAsync(JSON.stringify(offered))).toLocaleString();
    return offered.length === 1
        ? t`Every message carries 1 tool, about ${tokens} tokens.`
        : t`Every message carries ${offered.length} tools, about ${tokens} tokens.`;
}

/** Updates the text with the totals. A slower, older count does not replace a newer one. */
async function drawTotals() {
    const run = ++totalsRun;
    const text = await getTotalsText();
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
    const headerName = connection?.auth?.mode === 'header' ? connection.auth.name : '';
    const env = (connection?.env ?? []).map(name => `${name}=`);
    return {
        http: create('div', { class: 'tools_fields' },
            createField(t`Address`, createInput('url', connection?.url, { placeholder: 'https://example.com/mcp', inputmode: 'url' })),
            createField(t`Key`, createInput('key', '', { type: 'password', autocomplete: 'new-password', placeholder: connection?.hasKey ? t`A key is saved. Leave empty to keep it.` : t`Only if the server needs one` })),
            create('details', { open: !!headerName },
                create('summary', {}, t`More options`),
                createField(t`Header for the key`, createInput('header', headerName, { placeholder: 'Authorization' }), t`Leave empty unless the server asks for a different header.`),
                connection?.hasKey && create('label', { class: 'checkbox_label' }, create('input', { type: 'checkbox', name: 'forgetKey' }), create('span', {}, t`Delete the saved key`)))),
        stdio: create('div', { class: 'tools_fields' },
            create('p', { class: 'tools_quiet' }, t`This starts a program on the computer that runs SillyTavern. Only add programs you trust.`),
            createField(t`Program`, createInput('command', connection?.command, { placeholder: 'npx' })),
            createField(t`Arguments, one per line`, createArea('args', connection?.args ?? [], '-y\nsome-mcp-server')),
            createField(t`Folder`, createInput('cwd', connection?.cwd), t`Optional. The folder the program starts in.`),
            createField(t`Environment variables, one per line`, createArea('env', env, 'API_KEY=…'), t`Saved values are not shown. An empty value keeps the saved one.`)),
    };
}

const createField = (label, input, hint = '') => create('label', { class: 'tools_field' }, create('span', {}, label), input, hint && create('span', { class: 'tools_quiet' }, hint));
const createInput = (name, value = '', attributes = {}) => create('input', { class: 'text_pole', type: 'text', name, value, autocomplete: 'off', ...attributes });
const createArea = (name, lines, placeholder) => create('textarea', { class: 'text_pole', name, rows: 3, placeholder, spellcheck: 'false' }, lines.join('\n'));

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
        && createField(t`Kind`, createSelect({ http: t`Web address`, stdio: t`Program on the server` }, type, t`Kind of connection`, 'kind', showType));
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
            await refreshMcpTools(saved.id).catch(error => showConnectionError(saved, error));
        } catch (error) {
            problem.textContent = error.message;
            submit.disabled = false;
        }
    };

    const form = create('form', { class: 'tools_form', novalidate: true, onsubmit: onSubmit },
        create('h4', {}, connection ? t`Change "${connection.name}"` : t`Add connection`),
        kind,
        fields.http,
        fields.stdio,
        createField(t`Name`, createInput('name', connection?.name, { placeholder: t`Optional` })),
        problem,
        create('div', { class: 'tools_actions' }, submit, createButton(t`Cancel`, close, 'cancel')));
    showType(type);
    elements.form.replaceChildren(form);
    form.scrollIntoView({ block: 'nearest' });
    form.querySelector(`[name="${type === 'stdio' ? 'command' : 'url'}"]`).focus();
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

    if (type === 'stdio') {
        const command = get('command');
        const env = Object.fromEntries(getLines('env').map(line => {
            const [name, ...value] = line.split('=');
            const isSaved = connection?.env.includes(name.trim());
            return [name.trim(), value.join('=') || (isSaved ? null : '')];
        }));
        return { name: get('name') || command.split(/[\\/]/).pop(), command, args: getLines('args'), cwd: get('cwd'), env };
    }

    const url = get('url');
    const key = get('key');
    const header = get('header');
    const keepsKey = connection?.hasKey && !data.has('forgetKey');
    const auth = !key && !keepsKey ? { mode: 'none' } : header ? { mode: 'header', name: header } : { mode: 'bearer' };
    return { name: get('name') || (URL.canParse(url) ? new URL(url).hostname : t`MCP server`), url, key, auth };
}

function registerSlashCommands() {
    const states = Object.values(TOOL_STATE);
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'tools-state',
        returns: t`the state, always or off`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'state',
                description: t`when the model gets the tools`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumList: states,
                forceEnum: true,
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`name of an MCP connection or a tool of an extension`,
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
                enumProvider: () => getEntries().map(entry => new SlashCommandEnumValue(entry.title, entry.state, enumTypes.enum, entry.connection ? enumIcons.server : enumIcons.closure)),
                forceEnum: true,
            }),
        ],
        helpString: `
            <div>${t`Gets or sets when the model gets a tool, or all tools of an MCP connection.`}</div>
            <div>
                <strong>${t`Example:`}</strong>
                <ul><li><pre><code class="language-stscript">/tools-state state=off Story notes</code></pre></li></ul>
            </div>
        `,
        callback: async (args, value) => {
            const name = String(value).trim().toLowerCase();
            const entry = getEntries().find(x => x.title.toLowerCase() === name || (!x.connection && x.tools[0].tool.toLowerCase() === name));
            if (!entry) {
                toastr.warning(t`There is no connection or tool with the name "${value}".`);
                return '';
            }
            if (args.state === undefined) {
                return entry.state;
            }
            const state = String(args.state).toLowerCase();
            if (!states.includes(state)) {
                toastr.warning(t`The state must be one of: ${states.join(', ')}.`);
                return '';
            }
            await changeState(entry, state);
            return state;
        },
    }));
}

/** Creates the drawer with the connections and the tools. */
export function initToolsDrawer() {
    const useTools = create('input', {
        type: 'checkbox',
        // The setting belongs to the chat completion preset, so it is changed there
        onchange: () => {
            $('#openai_function_calling').prop('checked', useTools.checked).trigger('input');
            drawList();
        },
    });
    const searchInput = create('input', {
        class: 'text_pole', type: 'search', placeholder: t`Search tools`, 'aria-label': t`Search tools`,
        oninput: () => {
            search = searchInput.value.trim();
            drawList();
        },
    });
    elements = {
        root: document.getElementById('tools_drawer'),
        useTools,
        totals: create('p', { class: 'tools_totals', role: 'status' }),
        form: create('div'),
        list: create('div'),
    };
    elements.root.append(
        create('div', { class: 'tools_head' }, create('h3', {}, t`Tools`), create('label', { class: 'checkbox_label' }, useTools, create('span', {}, t`Use in replies`))),
        elements.totals,
        searchInput,
        elements.form,
        elements.list,
    );

    const isVisible = () => elements.root.parentElement.classList.contains('openDrawer');
    document.querySelector('#tools-settings-button .drawer-toggle').addEventListener('click', drawList);
    // A redraw while a button is pressed would replace the button, and the click would be lost. So it waits for the release.
    let isPressed = false;
    let isDrawDue = false;
    const drawIfVisible = () => {
        isDrawDue = isPressed;
        !isPressed && isVisible() && drawList();
    };
    const onRelease = () => {
        isPressed = false;
        isDrawDue && setTimeout(drawIfVisible);
    };
    elements.root.addEventListener('pointerdown', () => { isPressed = true; });
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', onRelease);
    mcpEvents.addEventListener('change', drawIfVisible);
    registerSlashCommands();
}
