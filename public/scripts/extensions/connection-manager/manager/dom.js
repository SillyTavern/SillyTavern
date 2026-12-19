/**
 * Small helpers to build the manager's markup. Text is always set as text, never as HTML.
 */

/**
 * Creates an element.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag Tag name
 * @param {Record<string, any>} [props] Attributes. `class`, `text` and `on` (event listeners by name) are handled separately; `true` sets an empty attribute, and `false`, `null` and `undefined` leave it out.
 * @param {(Node|string|null|undefined|false)[]} [children] Child nodes; empty values are skipped
 * @returns {HTMLElementTagNameMap[K]} The element
 */
export function create(tag, props = {}, children = []) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (name === 'class') {
            element.className = value;
        } else if (name === 'text') {
            element.textContent = value;
        } else if (name === 'on') {
            Object.entries(value).forEach(([event, listener]) => element.addEventListener(event, /** @type {EventListener} */(listener)));
        } else {
            element.setAttribute(name, value === true ? '' : String(value));
        }
    }
    element.append(...children.filter(child => child !== null && child !== undefined && child !== false && child !== ''));
    return element;
}

/**
 * @param {string} name Font Awesome icon class
 * @param {string} [className] More classes
 * @returns {HTMLElement} Decorative icon
 */
export function icon(name, className = '') {
    return create('i', { class: `fa-solid fa-fw ${name} ${className}`.trim(), 'aria-hidden': 'true' });
}

/**
 * Creates a button in the style of the app.
 * @param {object} options Options
 * @param {string} options.key Identifies the button, so it can keep the focus when the view is drawn again
 * @param {string} [options.icon] Font Awesome icon class
 * @param {string} [options.text] Visible text. A button without it needs a title.
 * @param {string} [options.title] Tooltip, and the name of a button without text
 * @param {string} [options.class] More classes
 * @param {boolean} [options.disabled] Whether the button is disabled
 * @param {Record<string, any>} [options.attributes] More attributes
 * @param {(event: MouseEvent) => void} options.onClick Click listener
 * @returns {HTMLButtonElement} The button
 */
export function button({ key, icon: iconName, text, title, class: className = '', disabled = false, attributes = {}, onClick }) {
    return create('button', {
        type: 'button',
        class: `menu_button ${text ? 'menu_button_icon' : ''} ${className}`.trim(),
        title,
        'aria-label': text ? undefined : title,
        'data-key': key,
        disabled,
        ...attributes,
        on: { click: onClick },
    }, [iconName && icon(iconName), text && create('span', { text })]);
}

/**
 * Creates an on/off switch. It is a checkbox, so it works with keyboard and screen readers.
 * @param {object} options Options
 * @param {string} options.key Identifies the control, so it can keep the focus when the view is drawn again
 * @param {string} options.label Accessible name
 * @param {boolean} options.checked Whether it is on
 * @param {boolean} [options.disabled] Whether it can be changed
 * @param {(checked: boolean) => void} options.onChange Called with the new state
 * @returns {HTMLInputElement} The switch
 */
export function toggle({ key, label, checked, disabled = false, onChange }) {
    const input = create('input', {
        type: 'checkbox',
        role: 'switch',
        class: 'cpm-switch',
        'aria-label': label,
        'data-key': key,
        disabled,
        on: { change: () => onChange(input.checked) },
    });
    input.checked = checked;
    return input;
}

/**
 * Creates a dropdown.
 * @param {object} options Options
 * @param {string} options.key Identifies the control, so it can keep the focus when the view is drawn again
 * @param {string} [options.id] Element id, for a label
 * @param {string} [options.label] Accessible name, if there is no label element
 * @param {string} options.value Selected value
 * @param {{value: string, label: string}[]} options.choices Choices
 * @param {(value: string) => void} options.onChange Called with the new value
 * @returns {HTMLSelectElement} The dropdown
 */
export function dropdown({ key, id, label, value, choices, onChange }) {
    const select = create('select', { class: 'text_pole', id, 'aria-label': label, 'data-key': key, on: { change: () => onChange(select.value) } },
        choices.map(choice => new Option(choice.label, choice.value)));
    select.value = value;
    return select;
}

/**
 * Replaces the content of a region. The focused control keeps the focus if it is still there,
 * text that is being typed keeps its cursor, and areas with `data-scroll` keep their position.
 * @param {HTMLElement} region Region to fill
 * @param {(Node|null|undefined|false)[]} children New content
 */
export function redraw(region, children) {
    const focused = region.contains(document.activeElement) ? /** @type {HTMLElement} */(document.activeElement) : null;
    const key = focused?.dataset.key;
    const isText = focused instanceof HTMLInputElement && ['text', 'search'].includes(focused.type);
    const selection = isText ? [focused.selectionStart, focused.selectionEnd] : null;
    const scrolled = [region, ...region.querySelectorAll('[data-scroll]')].map(element => ({ name: element.getAttribute('data-scroll'), top: element.scrollTop }));

    region.replaceChildren(...children.filter(child => child instanceof Node));
    for (const { name, top } of scrolled) {
        const element = name ? region.querySelector(`[data-scroll="${CSS.escape(name)}"]`) : region;
        if (element) element.scrollTop = top;
    }
    if (!key) return;

    const next = /** @type {HTMLElement} */(region.querySelector(`[data-key="${CSS.escape(key)}"]`));
    next?.focus({ preventScroll: true });
    if (selection && next instanceof HTMLInputElement) {
        next.setSelectionRange(selection[0], selection[1]);
    }
}
