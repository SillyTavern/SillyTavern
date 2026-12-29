import { sanitizeMessageHtml } from '../script.js';
import { getExtensionManifest } from './extensions.js';
import { t } from './i18n.js';
import { APP_SELECTOR, createAppBlock, isAppRunning } from './mcp-apps.js';
import { ASK_USER } from './tool-access.js';
import { formatQuestion, QUESTION_PLACE } from './tool-questions.js';
import { copyText, humanFileSize } from './utils.js';

/** @typedef {import('./tool-calling.js').ToolInvocation} ToolInvocation */
/** @typedef {import('./tool-calling.js').PendingToolInvocation} PendingToolInvocation */

/** This many calls in a row are gathered into one line. */
const GROUP_SIZE = 3;

/**
 * @param {string} name Font Awesome icon name
 * @returns {HTMLElement} The icon
 */
function createIcon(name) {
    const icon = document.createElement('i');
    icon.classList.add('fa-solid', 'fa-fw', name);
    icon.ariaHidden = 'true';
    return icon;
}

/**
 * @param {string} className Class name
 * @param {...(string|Node)} children Text is added as text, never as HTML
 * @returns {HTMLDivElement} The element
 */
function createBlock(className, ...children) {
    const block = document.createElement('div');
    block.classList.add(className);
    block.append(...children);
    return block;
}

/**
 * Creates a quiet line that opens to show more.
 * @param {object} options Options
 * @param {string} options.icon Icon name
 * @param {string} options.title What happened
 * @param {string} [options.hint] Short detail next to the title
 * @param {string} [options.state] State for the stylesheet
 * @param {Node[]} options.content What the line shows when it is open
 * @returns {HTMLDetailsElement} The line
 */
function createLine({ icon, title, hint = '', state = 'done', content }) {
    const line = document.createElement('details');
    line.classList.add('tool_call_line');
    line.dataset.state = state;

    const summary = document.createElement('summary');
    const titleElement = document.createElement('span');
    titleElement.classList.add('tool_call_title');
    titleElement.textContent = title;
    summary.append(createIcon(icon), titleElement);
    if (hint) {
        const hintElement = document.createElement('span');
        hintElement.classList.add('tool_call_hint');
        hintElement.textContent = hint;
        summary.append(hintElement);
    }
    const arrow = createIcon('fa-chevron-right');
    arrow.classList.add('tool_call_arrow');
    summary.append(arrow);

    line.append(summary, ...content);
    return line;
}

/**
 * @param {any} value Parameters or a result, as stored
 * @returns {any} Parsed JSON, or the value itself if it is not JSON
 */
function parseValue(value) {
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

const isObject = value => typeof value === 'object' && value !== null;
const formatValue = value => isObject(value) ? JSON.stringify(value, null, 2) : String(value ?? '');

/**
 * Creates the mark that tells which extension a tool is from, like the one for slash commands and macros.
 * @param {import('./utils.js').ExtensionSource?} extension Extension that registered the tool
 * @returns {HTMLElement?} The mark, or null if the tool is not from an extension
 */
export function createSourceMark(extension) {
    if (!extension) {
        return null;
    }
    const mark = document.createElement('span');
    mark.classList.add('tool_call_source', extension.isThirdParty ? 'isThirdParty' : 'isCore');
    mark.title = [t`Extension`, extension.isThirdParty ? t`Third Party` : t`Built-in`, extension.name].join('\n');
    mark.append(createIcon('fa-cubes'), getExtensionManifest(extension.name)?.display_name || extension.name);
    return mark;
}

const formatAnswer = answer => answer === null ? t`skipped` : answer || t`answered`;

/**
 * Creates what stays of a question after the user answered it.
 * @param {import('./tool-questions.js').AnsweredQuestion} question Question and answer
 * @returns {HTMLDivElement} The element
 */
function createAnsweredQuestion({ question, answer }) {
    const text = document.createElement('span');
    text.classList.add('tool_call_title');
    text.textContent = question;
    const hint = document.createElement('span');
    hint.classList.add('tool_call_hint');
    hint.textContent = formatAnswer(answer);
    return createBlock('tool_call_question', createIcon('fa-circle-question'), text, hint);
}

/**
 * Creates the mark that tells which connection a tool is from.
 * @param {string} [name] Name of the connection
 * @returns {HTMLElement?} The mark, or null if the tool is not from a connection
 */
function createConnectionMark(name) {
    if (!name) {
        return null;
    }
    const mark = document.createElement('span');
    mark.classList.add('tool_call_source');
    mark.title = t`Connection`;
    mark.append(createIcon('fa-plug'), name);
    return mark;
}

/**
 * @param {ToolInvocation|PendingToolInvocation} invocation Tool call
 * @returns {HTMLDetailsElement} The line for this call
 */
function createCallLine(invocation) {
    const { name, displayName, error, stopped } = invocation;
    const pending = 'pending' in invocation;
    const parameters = parseValue(invocation.parameters);
    const fields = isObject(parameters) ? Object.entries(parameters) : [];
    const body = createBlock('tool_call_body');

    if (fields.length) {
        const list = document.createElement('dl');
        for (const [key, value] of fields) {
            const term = document.createElement('dt');
            term.textContent = key;
            const description = document.createElement('dd');
            description.textContent = formatValue(value);
            list.append(term, description);
        }
        body.append(list);
    }
    if (!pending) {
        const result = document.createElement('pre');
        result.classList.add('tool_call_result');
        result.textContent = formatValue(parseValue(invocation.result));
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.classList.add('tool_call_copy');
        copy.textContent = t`Copy`;
        copy.addEventListener('click', async () => {
            await copyText(JSON.stringify({ parameters, result: parseValue(invocation.result) }, null, 2));
            toastr.info(t`Copied!`, '', { timeOut: 2000 });
        });
        const source = createSourceMark(invocation.extension) ?? createConnectionMark(invocation.connection) ?? '';
        body.append(result, createBlock('tool_call_footer', source, copy));
    }

    const label = displayName || name;
    const values = fields.map(([, value]) => value).filter(value => !isObject(value) && String(value ?? '').trim());
    if (pending) {
        return createLine({ icon: 'fa-circle-notch', title: invocation.message || label, state: 'running', content: [body] });
    }
    if (isAnswered(invocation)) {
        const [{ question, answer }] = invocation.questions;
        const title = new DOMParser().parseFromString(formatQuestion(question), 'text/html').body.textContent.trim();
        return createLine({ icon: 'fa-circle-question', title, hint: formatAnswer(answer), state: 'answered', content: [body] });
    }
    if (stopped) {
        return createLine({ icon: 'fa-circle-stop', title: label, hint: t`stopped`, state: 'stopped', content: [body] });
    }
    return error
        ? createLine({ icon: 'fa-triangle-exclamation', title: label, hint: t`failed`, state: 'failed', content: [body] })
        : createLine({ icon: 'fa-wrench', title: label, hint: values.join(', '), content: [body] });
}

/**
 * @param {ToolInvocation|PendingToolInvocation} invocation Tool call
 * @returns {boolean} Whether the call was nothing but a question of the model, which the user answered or skipped
 */
const isAnswered = invocation => invocation.name === ASK_USER && !('pending' in invocation) && invocation.questions?.length > 0;

/**
 * Creates the link to a file that a tool made.
 * @param {{url: string, name: string, size: number}} file The file
 * @returns {HTMLElement?} The block, or null if it is not one of the files of the user
 */
function createFileBlock({ url, name, size }) {
    const { origin, pathname } = new URL(String(url ?? ''), window.location.origin);
    if (origin !== window.location.origin || !pathname.startsWith('/user/files/')) {
        return null;
    }
    const link = document.createElement('a');
    link.classList.add('tool_call_file');
    link.href = pathname;
    link.download = String(name).split('/').pop();
    const title = document.createElement('span');
    title.classList.add('tool_call_title');
    title.textContent = name;
    const hint = document.createElement('span');
    hint.classList.add('tool_call_hint');
    hint.textContent = humanFileSize(Number(size) || 0);
    link.append(createIcon('fa-file-arrow-down'), title, hint);
    return createBlock('tool_call_block', link);
}

/**
 * @param {import('./tool-calling.js').ToolResultBlock} block What a tool shows to the user
 * @param {ToolInvocation|PendingToolInvocation} invocation The tool call
 * @returns {HTMLElement?} The block, or null if nothing of it may be shown
 */
function createResultBlock(block, invocation) {
    if (block?.type === 'app') {
        return createAppBlock(block, parseValue(invocation.parameters));
    }
    if (block?.type === 'file') {
        return createFileBlock(block);
    }
    let html = '';
    if (block?.type === 'html') {
        html = String(block.html ?? '');
    } else if (block?.type === 'image') {
        // In a separate document, so that nothing loads before it is sanitized
        const image = document.implementation.createHTMLDocument('').createElement('img');
        image.setAttribute('src', String(block.url ?? ''));
        image.alt = image.title = block.title ?? '';
        html = image.outerHTML;
    } else if (block?.type === 'audio') {
        const audio = document.implementation.createHTMLDocument('').createElement('audio');
        audio.setAttribute('src', String(block.url ?? ''));
        audio.controls = true;
        audio.title = block.title ?? '';
        html = audio.outerHTML;
    } else {
        console.warn('[ToolManager] Unknown tool result block:', block);
    }
    const element = createBlock('tool_call_block');
    element.innerHTML = sanitizeMessageHtml(html, { scope: '.tool_call_block' });
    return element.hasChildNodes() ? element : null;
}

/**
 * Creates the lines for tool calls that were made together. Only displays them, never runs anything.
 * @param {(ToolInvocation|PendingToolInvocation)[]} invocations Tool calls in the order they were made
 * @returns {HTMLElement} The lines
 */
export function createToolCallLines(invocations) {
    const lines = [];
    let quietCalls = [];
    const flush = () => {
        lines.push(...createQuietLines(quietCalls));
        quietCalls = [];
    };
    for (const invocation of invocations) {
        quietCalls.push(invocation);
        // Questions and results that are more than text stay visible, right below their call
        const isQuestion = isAnswered(invocation);
        const blocks = [
            ...(isQuestion ? [] : invocation.questions ?? []).map(createAnsweredQuestion),
            ...(invocation.blocks ?? []).map(block => createResultBlock(block, invocation)).filter(Boolean),
            ...('pending' in invocation ? [createBlock(QUESTION_PLACE)] : []),
        ];
        if (blocks.length || isQuestion) {
            quietCalls.pop();
            flush();
            lines.push(createCallLine(invocation), ...blocks);
        }
    }
    flush();
    return createBlock('tool_calls', ...lines);
}

/**
 * Replaces what is drawn in an element. Apps that are running stay where they are, because a page starts again when it is moved.
 * @param {Element} parent Element to draw into
 * @param {Element[]} children New content
 */
export function replaceToolCalls(parent, children) {
    const getApps = element => element.matches(APP_SELECTOR) ? [element] : [...element.querySelectorAll(APP_SELECTOR)];
    const running = new Map([...parent.children].flatMap(child => getApps(child).filter(isAppRunning).map(app => [app.dataset.app, child])));
    const kept = new Map(children.map(child => [child, getApps(child).map(app => running.get(app.dataset.app)).find(Boolean)]));
    const keptChildren = new Set(kept.values());
    [...parent.children].filter(child => !keptChildren.has(child)).forEach(child => child.remove());

    let next = null;
    for (const child of children.toReversed()) {
        const old = kept.get(child);
        if (!old) {
            parent.insertBefore(child, next);
        } else if (!old.matches(APP_SELECTOR)) {
            replaceToolCalls(old, [...child.children]);
        }
        next = old ?? child;
    }
}

/**
 * @param {(ToolInvocation|PendingToolInvocation)[]} invocations Tool calls without visible results
 * @returns {HTMLElement[]} One line per call, or a single line if there are many
 */
function createQuietLines(invocations) {
    const lines = invocations.map(createCallLine);
    if (lines.length < GROUP_SIZE || invocations.some(invocation => 'pending' in invocation || invocation.stopped)) {
        return lines;
    }
    const failed = invocations.filter(invocation => invocation.error).length;
    return [createLine({
        icon: 'fa-wrench',
        title: t`Used ${lines.length} tools`,
        hint: failed ? t`${failed} failed` : '',
        content: [createBlock('tool_call_group', ...lines)],
    })];
}

/**
 * Creates the line for what the model thought before it called tools.
 * @param {string} html Formatted and sanitized reasoning
 * @returns {HTMLElement} The line
 */
export function createThoughtLine(html) {
    const text = createBlock('tool_call_text');
    text.innerHTML = html;
    return createBlock('tool_calls', createLine({ icon: 'fa-lightbulb', title: t`Thought`, content: [text] }));
}
