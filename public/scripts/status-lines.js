/**
 * Status lines: short texts that extensions keep in view above the chat input, such as the current task.
 */

import { event_types, eventSource } from './events.js';

/**
 * @typedef {object} StatusLineDefinition
 * @property {string} label What the line is about, usually the name of the extension. Shown in the tooltip
 * @property {string} text The text to keep in view. It is shown on one line, as plain text
 * @property {string} [icon='fa-puzzle-piece'] Font Awesome icon class (e.g. 'fa-list-check')
 * @property {() => any} [run] Called when the line is used. Without it, the line is only text
 */

/** @typedef {{ id: string, label: string, text: string, icon: string, run: (() => any)|null }} StatusLine */

/** @type {Map<string, { line: StatusLine, element: HTMLElement }>} */
const statusLines = new Map();

/**
 * Shows a status line, or updates the one with this ID in its place.
 * @param {string} id Stable ID that is unique among all extensions, so start it with the name of yours (e.g. 'my-extension:task')
 * @param {StatusLineDefinition} definition What to show and what to do
 */
export function setStatusLine(id, { label, text, icon = 'fa-puzzle-piece', run = null }) {
    if (!id || typeof id !== 'string') throw new Error('A status line needs an ID.');
    if (!label || typeof label !== 'string') throw new Error('A status line needs a label.');
    if (!text || typeof text !== 'string') throw new Error('A status line needs a text. Remove it to show nothing.');
    if (run !== null && typeof run !== 'function') throw new Error('The run of a status line has to be a function.');

    const line = { id, label, text, icon, run };
    const shown = statusLines.get(id);
    const isSame = shown && Object.keys(line).every(key => shown.line[key] === line[key]);
    if (isSame) return;

    const element = shown?.element ?? createElement(id);
    statusLines.set(id, { line, element });
    render(element, line);
    eventSource.emit(event_types.STATUS_LINES_CHANGED);
}

/**
 * Removes a status line. Does nothing if there is none with this ID.
 * @param {string} id ID of the line
 */
export function removeStatusLine(id) {
    const shown = statusLines.get(id);
    if (!shown) return;
    statusLines.delete(id);
    shown.element.remove();
    eventSource.emit(event_types.STATUS_LINES_CHANGED);
}

/**
 * Lists the status lines in the order they are shown.
 * @returns {StatusLine[]} Copies of the lines. `run` is null for a line that is only text
 */
export function listStatusLines() {
    return [...statusLines.values()].map(({ line }) => ({ ...line }));
}

/**
 * @param {string} id ID of the line
 * @returns {HTMLElement} Its empty element, already on the page
 */
function createElement(id) {
    const element = document.createElement('div');
    element.dataset.statusLineId = id;
    element.append(document.createElement('i'), document.createElement('span'));
    // The line can be updated, so this looks up what it does now
    element.addEventListener('click', () => statusLines.get(id)?.line.run?.());
    document.getElementById('status_lines').append(element);
    return element;
}

/**
 * @param {HTMLElement} element Element of the line
 * @param {StatusLine} line What it has to show
 */
function render(element, { label, text, icon, run }) {
    const [iconElement, textElement] = element.children;
    element.className = run ? 'status_line interactable' : 'status_line';
    element.title = `${label}: ${text}`;
    iconElement.className = `fa-solid ${icon}`;
    textElement.textContent = text;
}
