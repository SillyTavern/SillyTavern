/**
 * Creates an element. All texts are added as text, never as HTML.
 * @param {string} tag Tag name
 * @param {Record<string, any>} [attributes] Attributes, and event listeners that start with "on"
 * @param {...(Node|string|null|false|undefined)} children Content
 * @returns {any} The element
 */
export function create(tag, attributes = {}, ...children) {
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

export const createIcon = name => create('i', { class: `fa-solid fa-fw ${name}`, 'aria-hidden': 'true' });

/**
 * @param {string} label Text of the button
 * @param {(event: MouseEvent) => any} onclick What it does
 * @param {string} [key] Identifies the button when the list is drawn again
 * @returns {HTMLButtonElement} The button
 */
export const createButton = (label, onclick, key) => create('button', { type: 'button', class: 'menu_button', 'data-key': key, onclick }, label);

/**
 * Creates a select for one of a few values.
 * @param {Record<string, string>} options Labels by value
 * @param {string} value Current value
 * @param {string} label What is chosen, for screen readers
 * @param {string} key Identifies the select when the list is drawn again
 * @param {(value: string) => void} onchange Called with the new value
 * @returns {HTMLSelectElement} The select
 */
export function createSelect(options, value, label, key, onchange) {
    return create('select', { class: 'text_pole tools_select', 'aria-label': label, 'data-value': value, 'data-key': key, onchange: event => onchange(event.target.value) },
        ...Object.entries(options).map(([name, text]) => create('option', { value: name, selected: name === value }, text)));
}

export const createField = (label, input, hint = '') => create('label', { class: 'tools_field' }, create('span', {}, label), input, hint && create('span', { class: 'tools_quiet' }, hint));
export const createInput = (name, value = '', attributes = {}) => create('input', { class: 'text_pole', type: 'text', name, value, autocomplete: 'off', ...attributes });
export const createArea = (name, lines, placeholder) => create('textarea', { class: 'text_pole', name, rows: 3, placeholder, spellcheck: 'false' }, lines.join('\n'));
