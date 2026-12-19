import { chat, Generate, getCurrentChatId, isGenerating, saveChatDebounced, scrollChatToBottom, sendMessageAsUser } from '../script.js';
import { eventSource, event_types } from './events.js';
import { t } from './i18n.js';
import { callToolForApp, getMcpStatus, getUsableConnection, leadsTo, readMcpResource } from './mcp.js';
import { getPageRule, getWebsiteAnswers, setWebsiteAnswers, toolEvents, TOOL_RULE } from './tool-access.js';
import { askUser } from './tool-questions.js';
import { delay, uuidv4 } from './utils.js';

/*
 * Shows the pages that MCP servers offer for the results of their tools (MCP Apps, SEP-1865).
 * A page is written by somebody else. It runs in a frame that cannot reach SillyTavern, see src/mcp/app-frame.js.
 * All it can do is to send messages, which are answered here.
 */

/** @typedef {import('./mcp.js').McpConnection} McpConnection */
/** @typedef {import('./mcp.js').McpTool} McpTool */

/**
 * @typedef {object} AppBlock The page of a tool call, as it is saved in the chat.
 * @property {'app'} type Kind of block
 * @property {string} id Unique id
 * @property {string} connection Id of the connection
 * @property {string} target Identifies the server that the result is from. The page gets it only from this server.
 * @property {string} source Name of the connection
 * @property {string} tool Name of the tool on the server
 * @property {string} title Name of the tool for the user
 * @property {string} uri Address of the page on the server
 * @property {object} [result] Result of the tool for the page. Missing if it is too large for the chat.
 * @property {string} [context] What the page told about its current state, for the model
 */

const PROTOCOL_VERSION = '2026-01-26';
const PAGE_TYPE = /^text\/html;\s*profile=mcp-app$/i;
const APP_TAG = 'tool-call-app';
const MAX_SAVED_RESULT_LENGTH = 512 * 1024;
const MAX_CONTEXT_LENGTH = 20 * 1000;
const TEARDOWN_TIMEOUT = 1000;
const ERROR = { UNKNOWN_METHOD: -32601, FAILED: -32000 };

/** Finds the pages in a message. */
export const APP_SELECTOR = APP_TAG;

/**
 * Results for the pages that are open in this chat, by the id of their block.
 * @type {Map<string, object>}
 */
const openApps = new Map();
let openAppsChat = '';

/**
 * Gets the address of the page that shows the results of a tool.
 * @param {McpTool} tool The tool
 * @returns {string} Address on the server, empty if the tool has no page
 */
export function getAppAddress({ _meta }) {
    const address = _meta?.ui?.resourceUri ?? _meta?.['ui/resourceUri'];
    return String(address ?? '').startsWith('ui://') ? address : '';
}

const isVisibleTo = (user, tool) => tool._meta?.ui?.visibility?.includes(user) ?? true;

/**
 * @param {McpTool} tool The tool
 * @returns {boolean} Whether the model can use the tool
 */
export const isForModel = tool => isVisibleTo('model', tool);

/**
 * @param {McpTool} tool The tool
 * @returns {boolean} Whether the pages of the same server can use the tool
 */
export const isForApps = tool => isVisibleTo('app', tool);

/**
 * Creates the block for the page of a tool call that was just made. It opens as soon as it is in the chat.
 * In an old chat, the page only opens after a click.
 * @param {McpConnection} connection Connection the tool belongs to
 * @param {McpTool} tool The tool
 * @param {object} result Result of the server
 * @returns {AppBlock} The block
 */
export function openNewApp(connection, tool, result) {
    const id = uuidv4();
    const chatId = getCurrentChatId();
    if (chatId !== openAppsChat) {
        openApps.clear();
        openAppsChat = chatId;
    }
    openApps.set(id, result);
    return {
        type: 'app',
        id,
        connection: connection.id,
        target: connection.target,
        source: connection.name,
        tool: tool.name,
        title: tool.title || tool.name,
        uri: getAppAddress(tool),
        ...(JSON.stringify(result).length <= MAX_SAVED_RESULT_LENGTH && { result }),
    };
}

/**
 * Gets the text of content that a page sent.
 * @param {any} content Content blocks, or a single one
 * @returns {string} Text
 */
const getText = content => [content ?? []].flat().filter(item => item?.type === 'text').map(item => String(item.text)).join('\n\n');

/**
 * Gets the look of SillyTavern for a page, so that it can fit in.
 * @param {Element} element Element whose colors count
 * @returns {{theme: 'light'|'dark', styles: {variables: Record<string, string>}}} Theme
 */
function getTheme(element) {
    const style = getComputedStyle(element);
    const root = getComputedStyle(document.documentElement);
    const [red, green, blue] = style.color.match(/[\d.]+/g).map(Number);
    const isTextBright = red * 0.299 + green * 0.587 + blue * 0.114 > 128;
    const mix = (percent, base) => `color-mix(in srgb, ${style.color} ${percent}%, ${base})`;
    const background = isTextBright ? '#171717' : '#ffffff';
    return {
        theme: isTextBright ? 'dark' : 'light',
        styles: {
            variables: {
                '--color-background-primary': background,
                '--color-background-secondary': mix(6, background),
                '--color-background-tertiary': mix(12, background),
                '--color-background-inverse': style.color,
                '--color-text-primary': style.color,
                '--color-text-secondary': mix(72, 'transparent'),
                '--color-text-tertiary': mix(55, 'transparent'),
                '--color-text-inverse': background,
                '--color-border-primary': mix(30, 'transparent'),
                '--color-border-secondary': mix(18, 'transparent'),
                '--color-border-tertiary': mix(10, 'transparent'),
                '--color-ring-primary': root.getPropertyValue('--SmartThemeQuoteColor').trim(),
                '--font-sans': style.fontFamily,
                '--font-mono': root.getPropertyValue('--monoFontFamily').trim(),
                '--font-text-md-size': style.fontSize,
                '--border-radius-sm': '5px',
                '--border-radius-md': '8px',
                '--border-radius-lg': '10px',
            },
        },
    };
}

/**
 * Loads the page of a tool.
 * @param {AppBlock} block The block
 * @param {AbortSignal} signal Cancels the request
 * @returns {Promise<{html: string, csp: object, prefersBorder: boolean}>} The page
 */
async function loadPage(block, signal) {
    const { uri } = block;
    const { contents = [] } = await readMcpResource(block, uri, signal);
    const page = contents.find(content => content.uri === uri) ?? contents[0];
    if (!PAGE_TYPE.test(page?.mimeType ?? '')) {
        throw new Error(t`The server did not send a page that can be shown.`);
    }
    const html = page.text ?? new TextDecoder().decode(Uint8Array.from(atob(page.blob ?? ''), character => character.charCodeAt(0)));
    const { csp = {}, prefersBorder = true } = page._meta?.ui ?? {};
    return { html, csp, prefersBorder };
}

/**
 * @param {any} source Address that a server declared
 * @returns {string} The website it belongs to, for example api.example.com
 */
const getWebsite = source => String(source).replace(/^\w+:\/\//, '').replace(/\/.*$/, '').toLowerCase();

/**
 * Gets the websites a page wants to load something from.
 * @param {any} csp What the server declared
 * @returns {string[]} Websites
 */
function getWebsites(csp) {
    const websites = [csp?.connectDomains, csp?.resourceDomains, csp?.frameDomains, csp?.baseUriDomains].flatMap(list => Array.isArray(list) ? list.map(getWebsite) : []);
    // The server never lets a page load from SillyTavern itself, see src/mcp/app-frame.js
    return [...new Set(websites)].filter(website => website && website !== location.host);
}

/**
 * Whether the user decided about a website for the pages of a connection.
 * @param {string} connection Id of the connection
 * @param {string} website The website
 * @returns {boolean|undefined} Whether it is allowed, undefined if the user was not asked yet
 */
function isWebsiteAllowed(connection, website) {
    const rule = getPageRule(connection);
    return rule === TOOL_RULE.ASK ? getWebsiteAnswers(connection)[website] : rule === TOOL_RULE.FREE;
}

/**
 * Sends a message of the user that a page wrote, and lets the model answer.
 * @param {string} text Text of the message
 */
async function sendUserMessage(text) {
    const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('send_textarea'));
    const setInput = value => {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    // What the user is writing right now is not part of this message
    const draft = input.value;
    setInput('');
    try {
        await sendMessageAsUser(text, '');
        await Generate('normal');
    } finally {
        draft && setInput([draft, input.value].filter(Boolean).join(' '));
    }
}

/** The page of a tool call in a message. It starts when it is added to the document and ends when it is removed. */
class ToolCallApp extends HTMLElement {
    /** @type {AppBlock|null} Without it, the element does nothing. Messages could contain such an element too. */
    block = null;
    /** @type {any} Arguments of the tool call */
    input = {};

    #controller = new AbortController();
    #frame = null;
    /** @type {MessagePort|null} */
    #port = null;
    #csp = {};
    /** @type {string[]} */
    #displayModes = [];
    /** Tools the user did not want to run for this page. It cannot ask again. */
    #refusedTools = new Set();
    #onTeardown = () => { };

    #requests = {
        'ping': () => ({}),
        'ui/initialize': params => this.#initialize(params),
        'tools/call': params => this.#callTool(params),
        'resources/read': ({ uri }) => readMcpResource(this.block, String(uri), this.#controller.signal),
        'ui/open-link': params => this.#openLink(params),
        'ui/message': params => this.#sendMessage(params),
        'ui/update-model-context': params => this.#updateContext(params),
        'ui/request-display-mode': ({ mode }) => ({ mode: this.#setDisplayMode(mode) }),
    };

    #notifications = {
        'ui/notifications/initialized': () => this.#sendResult(),
        'ui/notifications/size-changed': ({ height }) => this.#setHeight(height),
        'notifications/message': ({ level, data }) => console.debug(`[MCP] ${this.block.source}, page of ${this.block.tool} (${level}):`, data),
    };

    connectedCallback() {
        if (!this.block) {
            return;
        }
        openApps.has(this.block.id) ? this.#open() : this.#draw('closed');
    }

    disconnectedCallback() {
        this.#stop();
    }

    get isRunning() {
        return this.isConnected && ['loading', 'asking', 'open'].includes(this.dataset.state);
    }

    #stop() {
        this.#controller.abort(new Error('The page was closed.'));
        this.#port?.close();
        this.#port = this.#frame = null;
    }

    /**
     * @param {'closed'|'loading'|'asking'|'open'|'failed'} state What to show
     * @param {...Node} content Content below the title
     */
    #draw(state, ...content) {
        const createButton = (icon, label, onclick) => {
            const button = Object.assign(document.createElement('button'), { type: 'button', title: label, ariaLabel: label, onclick });
            const iconElement = document.createElement('i');
            iconElement.className = `fa-solid fa-fw ${icon}`;
            iconElement.ariaHidden = 'true';
            button.append(iconElement);
            return button;
        };
        const title = document.createElement('span');
        title.className = 'tool_app_title';
        title.textContent = `${this.block.title} · ${this.block.source}`;
        const bar = document.createElement('div');
        bar.className = 'tool_app_bar';
        bar.append(title);
        if (state === 'closed' || state === 'failed') {
            const open = Object.assign(document.createElement('button'), { type: 'button', className: 'menu_button', textContent: state === 'failed' ? t`Try again` : t`Open`, onclick: () => this.#reopen() });
            bar.append(open);
        } else if (state !== 'asking') {
            bar.append(
                createButton('fa-expand tool_app_expand', t`Full screen`, () => this.#setDisplayMode('fullscreen')),
                createButton('fa-compress tool_app_compress', t`Leave full screen`, () => this.#setDisplayMode('inline')),
                createButton('fa-xmark', t`Close the page`, () => this.#close()));
        }
        this.dataset.state = state;
        this.replaceChildren(bar, ...content);
    }

    #showProblem(text) {
        this.#draw('failed', Object.assign(document.createElement('p'), { className: 'tool_app_problem', textContent: text }));
    }

    #reopen() {
        const { id, result } = this.block;
        if (!openApps.has(id) && !result) {
            return this.#showProblem(t`The result of this tool was too large to keep it in the chat.`);
        }
        openAppsChat = getCurrentChatId();
        openApps.set(id, openApps.get(id) ?? result);
        this.#open();
    }

    async #open() {
        const { signal } = this.#controller = new AbortController();
        const { connection, target, source, tool } = this.block;
        toolEvents.addEventListener('change', () => {
            if (!leadsTo(connection, target)) {
                // Nothing of this page may go to the new server
                this.#setDisplayMode('inline');
                this.#stop();
                this.#showProblem(t`The page was closed, because "${source}" was changed or removed.`);
            }
        }, { signal });
        this.#draw('loading', Object.assign(document.createElement('p'), { className: 'tool_app_loading', textContent: t`Loading…` }));
        try {
            const { html, csp, prefersBorder } = await loadPage(this.block, signal);
            signal.throwIfAborted();
            await this.#askForWebsites(getWebsites(csp), signal);
            const isAllowed = source => isWebsiteAllowed(connection, getWebsite(source));
            this.#csp = Object.fromEntries(Object.entries(csp).map(([name, list]) => [name, Array.isArray(list) ? list.filter(isAllowed) : []]));
            this.dataset.border = String(prefersBorder);
            this.#draw('open', this.#createFrame(html));
        } catch (error) {
            if (!signal.aborted) {
                console.error(`[MCP] ${source}: Could not open the page of ${tool}:`, error);
                this.#showProblem(error.message);
            }
        }
    }

    /**
     * Asks once for every website whether the pages of this connection may load from it.
     * @param {string[]} websites Where this page wants to load from
     * @param {AbortSignal} signal Stops to wait for the answer
     */
    async #askForWebsites(websites, signal) {
        const { connection, source } = this.block;
        const getUnknown = () => websites.filter(website => isWebsiteAllowed(connection, website) === undefined);
        const unknown = getUnknown();
        if (!unknown.length) {
            return;
        }
        const createText = (className, textContent) => Object.assign(document.createElement('p'), { className, textContent });
        const createChoice = (textContent, isAllowed) => Object.assign(document.createElement('button'), { type: 'button', className: 'menu_button', textContent, onclick: () => setWebsiteAnswers(connection, unknown, isAllowed) });
        const choices = document.createElement('div');
        choices.className = 'tool_app_choices';
        choices.append(createChoice(t`Allow`, true), createChoice(t`Open without them`, false));
        this.#draw('asking',
            createText('', t`This page wants to load from other websites:`),
            createText('tool_app_websites', unknown.join(', ')),
            createText('tool_app_loading', t`They will see your IP address. "${source}" asks only once for each website. You can change it in the Tools menu.`),
            choices);
        this.closest('.last_mes') && scrollChatToBottom({ waitForFrame: true });
        // Another page of the same connection or the Tools menu can answer it too
        await new Promise((resolve, reject) => {
            toolEvents.addEventListener('change', () => getUnknown().length || resolve(), { signal });
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
    }

    /**
     * @param {string} html The page
     * @returns {HTMLIFrameElement} Frame that shows it
     */
    #createFrame(html) {
        const frame = this.#frame = document.createElement('iframe');
        const colorScheme = getTheme(this).theme;
        frame.title = this.block.title;
        frame.setAttribute('sandbox', 'allow-scripts allow-forms');
        // The page would get a white background if its frame had another color scheme
        frame.style.colorScheme = colorScheme;
        frame.src = `/api/mcp/app-frame?csp=${encodeURIComponent(JSON.stringify(this.#csp))}`;
        frame.addEventListener('load', () => {
            const { port1, port2 } = new MessageChannel();
            this.#port = port1;
            port1.onmessage = ({ data }) => this.#onMessage(data);
            frame.contentWindow.postMessage({ html, colorScheme }, '*', [port2]);
        }, { once: true });
        return frame;
    }

    /** Ends the page. It gets a moment to finish what it does. */
    async #close() {
        this.#setDisplayMode('inline');
        openApps.delete(this.block.id);
        const answered = new Promise(resolve => this.#onTeardown = resolve);
        this.#send({ id: 'teardown', method: 'ui/resource-teardown', params: { reason: 'The user closed the page.' } });
        await Promise.race([answered, delay(TEARDOWN_TIMEOUT)]);
        if (this.isConnected) {
            this.#stop();
            this.#draw('closed');
        }
    }

    #send(message) {
        this.#port?.postMessage({ jsonrpc: '2.0', ...message });
    }

    /**
     * @param {any} message Message of the page
     */
    async #onMessage(message) {
        const { id, method, params } = message ?? {};
        if (typeof method !== 'string') {
            return id === 'teardown' && this.#onTeardown();
        }
        if (id === undefined) {
            return Object.hasOwn(this.#notifications, method) && this.#notifications[method](params ?? {});
        }
        if (!Object.hasOwn(this.#requests, method)) {
            return this.#send({ id, error: { code: ERROR.UNKNOWN_METHOD, message: `Unknown method ${method}` } });
        }
        try {
            this.#send({ id, result: await this.#requests[method](params ?? {}) });
        } catch (error) {
            this.#send({ id, error: { code: ERROR.FAILED, message: error.message } });
        }
    }

    #initialize({ appCapabilities }) {
        this.#displayModes = ['inline', 'fullscreen'].filter(mode => appCapabilities?.availableDisplayModes?.includes(mode) ?? true);
        const tool = getMcpStatus(this.block.connection).tools.find(({ name }) => name === this.block.tool);
        return {
            protocolVersion: PROTOCOL_VERSION,
            hostInfo: { name: 'SillyTavern', version: '1.0.0' },
            hostCapabilities: {
                openLinks: {},
                serverTools: {},
                serverResources: {},
                logging: {},
                message: { text: {} },
                updateModelContext: { text: {}, structuredContent: {} },
                sandbox: { csp: this.#csp },
            },
            hostContext: {
                ...getTheme(this),
                ...(tool && { toolInfo: { tool } }),
                ...this.#getSize(),
                availableDisplayModes: ['inline', 'fullscreen'],
                locale: navigator.language,
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                userAgent: 'SillyTavern',
                platform: 'web',
                deviceCapabilities: { touch: navigator.maxTouchPoints > 0, hover: matchMedia('(hover: hover)').matches },
            },
        };
    }

    #getSize() {
        const { clientWidth: width, clientHeight: height } = this.#frame;
        const displayMode = this.dataset.mode ?? 'inline';
        const maxHeight = parseFloat(getComputedStyle(this.#frame).maxHeight);
        return { displayMode, containerDimensions: displayMode === 'fullscreen' ? { width, height } : { width, maxHeight } };
    }

    #sendResult() {
        const isObject = typeof this.input === 'object' && this.input !== null;
        this.#send({ method: 'ui/notifications/tool-input', params: { arguments: isObject ? this.input : {} } });
        this.#send({ method: 'ui/notifications/tool-result', params: openApps.get(this.block.id) ?? this.block.result ?? { content: [] } });
    }

    #setHeight(height) {
        if (Number.isFinite(height) && height > 0 && this.#frame) {
            this.#frame.style.height = `${Math.ceil(height)}px`;
            this.closest('.last_mes') && scrollChatToBottom({ waitForFrame: true });
        }
    }

    /**
     * Shows the page in the chat or above everything else. It stays at its place in the document, because it would start again otherwise.
     * @param {string} mode Wanted display mode
     * @returns {string} The display mode now
     */
    #setDisplayMode(mode) {
        const current = this.dataset.mode ?? 'inline';
        if (!this.#frame || mode === current || !['inline', 'fullscreen'].includes(mode) || (mode === 'fullscreen' && !this.#displayModes.includes(mode))) {
            return current;
        }
        this.dataset.mode = mode;
        if (mode === 'fullscreen') {
            this.popover = 'manual';
            this.showPopover();
        } else {
            this.hidePopover();
            this.popover = null;
        }
        this.#send({ method: 'ui/notifications/host-context-changed', params: this.#getSize() });
        return mode;
    }

    async #callTool({ name, arguments: args = {} }) {
        if (this.#refusedTools.has(name)) {
            throw new Error('The user did not allow this call.');
        }
        this.#setDisplayMode('inline');
        const result = await callToolForApp(this.block, String(name), args, this.#controller.signal);
        if (!result) {
            this.#refusedTools.add(name);
            throw new Error('The user did not allow this call.');
        }
        return result;
    }

    /**
     * Asks whether the page may do something outside of its frame.
     * @param {string} message What it wants to do
     * @param {string} details What exactly
     * @param {string} yes Text of the button that allows it
     * @param {string} no Text of the button that does not
     */
    async #askUser(message, details, yes, no) {
        this.#setDisplayMode('inline');
        const { action } = await askUser({ source: this.block.source, message, details, skipLabel: no, actions: [{ value: 'yes', label: yes }] }, this.#controller.signal);
        if (action !== 'accept') {
            throw new Error('The user did not allow this.');
        }
    }

    async #openLink({ url }) {
        if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
            throw new Error('Only web pages can be opened.');
        }
        await this.#askUser(t`"${this.block.title}" wants to open a web page:`, url, t`Open`, t`Don't open`);
        window.open(url, '_blank', 'noopener,noreferrer');
        return {};
    }

    async #sendMessage({ content }) {
        const text = getText(content).trim();
        if (!text) {
            throw new Error('Only messages with text can be sent.');
        }
        await this.#askUser(t`"${this.block.title}" wants to send this message as you:`, text, t`Send`, t`Don't send`);
        if (isGenerating()) {
            throw new Error('A reply is being written right now.');
        }
        sendUserMessage(text).catch(error => console.error('[MCP] Could not send the message of a page:', error));
        return {};
    }

    /** Keeps what the page tells about its state. The model gets it with the result of the tool. */
    #updateContext({ content, structuredContent }) {
        getUsableConnection(this.block.connection, this.block.target);
        const context = [getText(content), structuredContent && JSON.stringify(structuredContent)].filter(Boolean).join('\n\n');
        if (context.length > MAX_CONTEXT_LENGTH) {
            throw new Error(`Only ${MAX_CONTEXT_LENGTH} characters are possible.`);
        }
        this.block.context = context;
        chat.length && saveChatDebounced();
        return {};
    }
}

customElements.define(APP_TAG, ToolCallApp);

/**
 * @param {Element} element An element found with APP_SELECTOR
 * @returns {boolean} Whether its page is open
 */
export const isAppRunning = element => element instanceof ToolCallApp && element.isRunning;

/**
 * Creates the element that shows the page of a tool call.
 * @param {AppBlock} block The block
 * @param {any} input Arguments of the tool call
 * @returns {HTMLElement} The element
 */
export function createAppBlock(block, input) {
    const element = Object.assign(document.createElement(APP_TAG), { block, input });
    element.dataset.app = block.id;
    return element;
}

eventSource.on(event_types.CHAT_CHANGED, chatId => {
    if (chatId !== openAppsChat) {
        openApps.clear();
    }
});
