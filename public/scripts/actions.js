/**
 * Actions: the buttons that extensions offer in the wand menu, on a message and beside the chat input.
 *
 * A registered action becomes an ordinary button in its place, and `listActions` reads the buttons that are there.
 * So the list also has the buttons that extensions add to the page themselves.
 */

/** @typedef {'wand'|'message'|'input'} ActionPlace The extensions (wand) menu, the buttons of a message, or beside the chat input */

/**
 * @typedef {object} ActionDefinition
 * @property {ActionPlace} place Where the action is shown
 * @property {string} label Name of the action. Shown as text in the wand menu and as tooltip elsewhere
 * @property {string} [icon='fa-puzzle-piece'] Font Awesome icon class (e.g. 'fa-wand-magic-sparkles')
 * @property {(target: { messageId?: number }) => any} run Called when the action is used. Message actions receive the ID of their message
 */

/**
 * @typedef {object} ActionRegistration
 * @property {string} id ID of the action
 * @property {() => void} unregister Removes the action. Safe to call more than once
 */

/**
 * @typedef {object} ListedAction
 * @property {string|null} id ID of a registered action, or null for a button that was added to the page directly
 * @property {string} label Name of the action
 * @property {string} icon Font Awesome classes of the icon, or an empty string
 * @property {HTMLElement} element The button on the page
 * @property {() => void} run Uses the action, like a click on its button
 */

const INPUT_SELECTOR = '#leftSendForm > *, #rightSendForm > *, #send_form .interactable';
/** Everything around the chat input that belongs to SillyTavern. Extensions load after this module. */
const ownInputElements = new Set(document.querySelectorAll('#send_form *'));
/** Parts of the form whose buttons aren't actions: Quick Replies and attached files. */
const OTHER_INPUT_PARTS = '#qr--bar, #file_form';

/** @type {Map<string, ActionDefinition>} */
const registeredActions = new Map();

/** @type {Record<ActionPlace, string>} Where the buttons of registered actions go. The template is what new messages are made from. */
const CONTAINERS = {
    wand: '#extensionsMenu',
    message: '#message_template .extraMesButtons, #chat .extraMesButtons',
    input: '#leftSendForm',
};

/**
 * Adds an action.
 * @param {string} id Stable ID that is unique among all extensions, so start it with the name of yours (e.g. 'my-extension:summarize')
 * @param {ActionDefinition} definition What to show and what to do
 * @returns {ActionRegistration} Handle to remove the action again
 */
export function registerAction(id, { place, label, icon = 'fa-puzzle-piece', run }) {
    if (!id || typeof id !== 'string') throw new Error('An action needs an ID.');
    if (registeredActions.has(id)) throw new Error(`Action ${id} is already registered.`);
    if (!Object.hasOwn(CONTAINERS, place)) throw new Error(`Unknown action place "${place}". Use one of: ${Object.keys(CONTAINERS).join(', ')}.`);
    if (!label || typeof label !== 'string') throw new Error('An action needs a label.');
    if (typeof run !== 'function') throw new Error('An action needs a run function.');

    const definition = { place, label, icon, run };
    registeredActions.set(id, definition);
    document.querySelectorAll(CONTAINERS[place]).forEach(container => container.append(createButton(id, definition)));

    return Object.freeze({
        id,
        unregister() {
            if (registeredActions.get(id) !== definition) return;
            registeredActions.delete(id);
            document.querySelectorAll(`[data-action-id="${CSS.escape(id)}"]`).forEach(button => button.remove());
        },
    });
}

/**
 * Lists the actions a user could use in one place right now: registered ones, and buttons added to the page directly.
 * @param {ActionPlace} place Where to look
 * @param {object} [options={}] Options
 * @param {number} [options.messageId] The message to list the actions of. Required for 'message'; it has to be displayed in the chat
 * @returns {ListedAction[]} Actions in the order they are shown
 */
export function listActions(place, { messageId } = {}) {
    return findButtons(place, messageId).map(element => ({
        id: element.dataset.actionId ?? null,
        label: getLabel(element),
        icon: getIcon(element),
        element,
        run: () => element.click(),
    }));
}

/**
 * @param {ActionPlace} place Where to look
 * @param {number} [messageId] Message to look at, for the 'message' place
 * @returns {HTMLElement[]} The buttons that are shown there when their menu is open
 */
function findButtons(place, messageId) {
    switch (place) {
        case 'wand': {
            // Containers around several entries are marked as interactable too, so only the innermost ones are entries
            const selector = '.list-group-item, .interactable';
            return getShown('#extensionsMenu', selector).filter(element => !element.querySelector(selector));
        }
        case 'message':
            return getShown(`#chat .mes[mesid="${Number(messageId)}"] .extraMesButtons`, ':scope > *');
        case 'input':
            return getShown('#send_form', INPUT_SELECTOR).filter(element => !ownInputElements.has(element)
                && element.id !== 'extensionsMenuButton'
                && !element.closest(OTHER_INPUT_PARTS)
                && !element.querySelector('.interactable'));
        default:
            throw new Error(`Unknown action place "${place}".`);
    }
}

/**
 * @param {string} menuSelector Menu to look in. It can be closed
 * @param {string} buttonSelector Buttons to look for
 * @returns {HTMLElement[]} Buttons that are not hidden within the menu
 */
function getShown(menuSelector, buttonSelector) {
    const menu = document.querySelector(menuSelector);
    const isShown = (/** @type {Element} */ element) => element === menu
        || (getComputedStyle(element).display !== 'none' && isShown(element.parentElement));
    return /** @type {HTMLElement[]} */ ([...menu?.querySelectorAll(buttonSelector) ?? []]).filter(isShown);
}

/**
 * @param {HTMLElement} element Button
 * @returns {string} Its text, or its tooltip if it only has an icon or a number, such as a counter
 */
function getLabel(element) {
    const text = element.textContent.trim();
    const label = (/\p{L}/u.test(text) && text) || element.title || element.getAttribute('aria-label') || text;
    return label.trim().replace(/\s+/g, ' ');
}

/**
 * @param {HTMLElement} element Button
 * @returns {string} Font Awesome classes of its icon
 */
function getIcon(element) {
    const icon = element.matches('[class*="fa-"]') ? element : element.querySelector('[class*="fa-"]');
    return [...icon?.classList ?? []].filter(name => name.startsWith('fa-')).join(' ');
}

/**
 * @param {string} id ID of the action
 * @param {ActionDefinition} definition Action to show
 * @returns {HTMLElement} Button in the markup of its place
 */
function createButton(id, { place, label, icon }) {
    const button = document.createElement('div');
    button.dataset.actionId = id;

    if (place === 'wand') {
        const iconElement = document.createElement('div');
        iconElement.className = `fa-solid ${icon} extensionsMenuExtensionButton`;
        const labelElement = document.createElement('span');
        labelElement.textContent = label;
        button.className = 'list-group-item flex-container flexGap5';
        button.append(iconElement, labelElement);
    } else {
        button.className = `${place === 'message' ? 'mes_button' : 'interactable'} fa-solid ${icon}`;
        button.title = label;
    }

    return button;
}

// Message buttons are cloned from the template for every message, so the click is handled here and not on the button
document.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('[data-action-id]') : null;
    const action = registeredActions.get(button?.getAttribute('data-action-id'));
    if (!action) return;

    const messageId = button.closest('.mes')?.getAttribute('mesid');
    action.run(action.place === 'message' ? { messageId: Number(messageId) } : {});
});
