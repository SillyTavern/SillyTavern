import { messageFormatting, name2, scrollChatToBottom } from '../script.js';
import { t } from './i18n.js';
import { playMessageSound } from './power-user.js';

/**
 * @typedef {object} QuestionOption
 * @property {string} value What the tool gets when the user picks it
 * @property {string} [label] Text for the user. Default: the value
 * @property {string} [description] More about the option
 */

/**
 * @typedef {object} QuestionField One thing the user can answer.
 * @property {string} name Name of the value in the answer
 * @property {'choice'|'text'|'number'|'boolean'} type Kind of answer
 * @property {string} [label] Text above the field
 * @property {string} [description] Text below the label
 * @property {boolean} [required] Whether the user has to answer it
 * @property {any} [value] Answer to start with
 * @property {QuestionOption[]} [options] For "choice": what the user can pick
 * @property {boolean} [multiple] For "choice": whether the user can pick several
 * @property {boolean} [freeText] For "choice": whether the user can also write an own answer
 * @property {string} [placeholder] Hint inside a text field
 * @property {string} [inputType] For "text": type of the input, for example "email"
 * @property {Record<string, string|number>} [limits] For "text" and "number": attributes of the input, for example "min"
 * @property {number} [minItems] For several picks: how many at least
 * @property {number} [maxItems] For several picks: how many at most
 */

/** @typedef {{title: string, text: string}} QuestionDetail Plain text with a title */

/**
 * @typedef {object} Question
 * @property {string} message What the user is asked
 * @property {boolean} [isFormatted] Whether the message looks like a message of the chat, with Markdown. Only for what the model asks itself.
 * @property {string} [source] Who asks
 * @property {QuestionField[]} [fields] What the user can answer
 * @property {string} [url] Page that the user has to open
 * @property {string|QuestionDetail[]} [details] Plain text that the question is about, for example the parameters of a call
 * @property {QuestionOption[]} [actions] Buttons that answer the question, instead of a button to send the fields. The answer has the value as "action".
 * @property {string} [skipLabel] Text of the button that skips the question
 */

/**
 * @typedef {object} QuestionAnswer
 * @property {'accept'|'decline'} action Whether the user answered or skipped the question
 * @property {Record<string, any>} [content] Answers by the name of the field. Fields without an answer are left out.
 */

/**
 * @typedef {object} AnsweredQuestion What stays in the chat of a question.
 * @property {string} question What the user was asked
 * @property {string|null} answer What the user answered. Empty if it was more than a single answer, null if the user skipped the question.
 */

/** A question goes in here, if a message has such an element. */
export const QUESTION_PLACE = 'tool_ask_place';

/** Questions are shown one after the other. */
let lastQuestion = Promise.resolve();

/**
 * The question that waits for an answer.
 * @type {HTMLElement|null}
 */
let openCard = null;

/**
 * Formats what the model asks like its messages.
 * @param {string} question What the user is asked
 * @returns {string} Sanitized HTML
 */
export const formatQuestion = question => messageFormatting(question, name2, false, false, -1);

/**
 * Creates an element. All texts are added as text, never as HTML.
 * @param {string} tag Tag name
 * @param {Record<string, any>} [properties] Properties of the element
 * @param {...(Node|string|null|false|undefined)} children Content
 * @returns {any} The element
 */
function create(tag, properties = {}, ...children) {
    const element = Object.assign(document.createElement(tag), properties);
    element.append(...children.filter(Boolean));
    return element;
}

const createOptionText = ({ value, label, description }) => create('span', { className: 'tool_ask_option_text' },
    create('span', {}, label || value),
    description && create('span', { className: 'tool_ask_quiet' }, description));

/**
 * Creates a text field that grows with its content. Enter sends the answer.
 * @param {Record<string, any>} properties Properties of the element
 * @returns {HTMLTextAreaElement} The field
 */
function createTextArea(properties) {
    const onkeydown = event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            event.target.form.requestSubmit();
        }
    };
    return create('textarea', { className: 'text_pole', rows: 1, onkeydown, ...properties });
}

/**
 * Creates the options of a choice, and the field for an own answer.
 * @param {QuestionField} field The field
 * @param {((value: string) => void)|null} onPick Called right after a click, if that already answers the whole question
 * @returns {{elements: HTMLElement[], read: () => any}} Elements, and how to get the answer
 */
function createChoice(field, onPick) {
    const { name, options = [], multiple = false, freeText = false, required = false, value } = field;
    const text = freeText ? createTextArea({ ariaLabel: t`Your own answer`, placeholder: field.placeholder || t`Something else…` }) : null;
    if (onPick) {
        const buttons = options.map(option => create('button', { type: 'button', className: 'tool_ask_option', onclick: () => onPick(option.value) }, createOptionText(option)));
        if (text) {
            text.required = required;
        }
        return { elements: [...buttons, text].filter(Boolean), read: () => text?.value.trim() };
    }

    const selected = [value ?? []].flat();
    const inputs = options.map(option => create('input', { type: multiple ? 'checkbox' : 'radio', name, value: option.value, checked: selected.includes(option.value) }));
    const read = () => {
        const picked = [...inputs.filter(input => input.checked).map(input => input.value), text?.value.trim()].filter(Boolean);
        return multiple ? picked : picked.at(-1);
    };
    const check = () => {
        const { length } = [read() ?? []].flat();
        const min = Math.max(field.minItems ?? 0, required ? 1 : 0);
        const max = field.maxItems ?? Infinity;
        // An optional choice may also stay empty
        const isMissing = length < min && (length || required);
        inputs[0]?.setCustomValidity(isMissing ? t`Pick at least ${min}.` : length > max ? t`Pick at most ${max}.` : '');
    };
    inputs.forEach(input => input.addEventListener('change', check));
    text?.addEventListener('input', check);
    check();
    return {
        elements: [...inputs.map((input, index) => create('label', { className: 'tool_ask_option' }, input, createOptionText(options[index]))), text].filter(Boolean),
        read,
    };
}

/**
 * Creates a field that is not a choice.
 * @param {QuestionField} field The field
 * @returns {{elements: HTMLElement[], read: () => any}} Elements, and how to get the answer
 */
function createInput({ type, name, label, description, required = false, value, placeholder = '', inputType = '', limits = {} }) {
    if (type === 'boolean') {
        const input = create('input', { type: 'checkbox', checked: value === true });
        return { elements: [create('label', { className: 'tool_ask_option' }, input, createOptionText({ value: name, label, description }))], read: () => input.checked };
    }
    const properties = { className: 'text_pole', required, placeholder, ariaLabel: label || t`Your answer`, value: value ?? '', autocomplete: 'off' };
    const input = type === 'number'
        ? create('input', { type: 'number', step: 'any', ...properties })
        : inputType ? create('input', { type: inputType, ...properties }) : createTextArea(properties);
    Object.entries(limits).forEach(([attribute, limit]) => input.setAttribute(attribute, String(limit)));
    const read = () => {
        const text = input.value.trim();
        if (!text) {
            return undefined;
        }
        return type === 'number' ? Number(text) : inputType === 'datetime-local' ? new Date(text).toISOString() : text;
    };
    return { elements: [input], read };
}

/**
 * Creates what a question is about. A text cannot look like the title of another one, because each has an element of its own.
 * @param {string|QuestionDetail} detail Plain text, or one with a title
 * @returns {HTMLElement[]} Elements
 */
function createDetail(detail) {
    const createText = text => create('pre', { className: 'tool_ask_details' }, text);
    return typeof detail === 'string' ? [createText(detail)] : [create('div', { className: 'tool_ask_detail_title' }, detail.title), createText(detail.text)];
}

/**
 * Creates the card with a question.
 * @param {Question} question The question
 * @param {(answer: QuestionAnswer) => void} onAnswer Called with the answer
 * @returns {HTMLElement} The card
 */
function createCard({ message, isFormatted = false, source, fields = [], url = '', details = '', actions = [], skipLabel = t`Skip` }, onAnswer) {
    const [first] = fields;
    const isSingle = fields.length === 1;
    const onPick = isSingle && first.type === 'choice' && !first.multiple ? value => onAnswer({ action: 'accept', content: { [first.name]: value } }) : null;
    const parts = fields.map(field => ({ field, ...(field.type === 'choice' ? createChoice(field, onPick) : createInput(field)) }));
    const needsSend = !actions.length && (!onPick || first.freeText);

    const onsubmit = event => {
        event.preventDefault();
        const answers = parts.map(({ field, read }) => [field.name, read()]).filter(([, value]) => value !== undefined && value !== '');
        onAnswer({ action: 'accept', content: Object.fromEntries(answers) });
    };
    const createField = ({ field, elements }) => {
        const title = !isSingle && field.type !== 'boolean' ? field.label || field.name : isSingle && field.type !== 'boolean' ? field.label : '';
        return create('fieldset', { className: 'tool_ask_field' },
            title && title !== message && create('legend', {}, title),
            field.type !== 'boolean' && field.description && create('p', { className: 'tool_ask_quiet' }, field.description),
            ...elements);
    };
    const card = create('form', { className: 'tool_ask', tabIndex: -1, onsubmit },
        create('div', { className: 'tool_ask_content' },
            source && create('div', { className: 'tool_ask_quiet' }, source),
            isFormatted
                ? create('div', { className: 'tool_call_text', id: 'tool_ask_message', innerHTML: formatQuestion(message) })
                : create('p', { className: 'tool_ask_message', id: 'tool_ask_message' }, message),
            url && create('p', { className: 'tool_ask_url' }, url),
            ...[details].flat().filter(Boolean).flatMap(createDetail),
            ...parts.map(createField)),
        create('div', { className: 'tool_ask_actions' },
            create('button', { type: 'button', className: 'menu_button', onclick: () => onAnswer({ action: 'decline' }) }, skipLabel),
            url && create('a', { className: 'menu_button', href: url, target: '_blank', rel: 'noopener noreferrer' }, t`Open page`),
            ...actions.map(({ value, label }) => create('button', { type: 'button', className: 'menu_button', onclick: () => onAnswer({ action: 'accept', content: { action: value } }) }, label || value)),
            needsSend && create('button', { type: 'submit', className: 'menu_button' }, url ? t`Continue` : t`Send`)));
    card.setAttribute('aria-labelledby', 'tool_ask_message');
    return card;
}

/**
 * Puts the open question into the message whose tool asks it. Without such a message, it goes above the input of the chat.
 * Has to be called after the message was drawn again.
 */
export function placeQuestion() {
    if (!openCard) {
        return;
    }
    const place = document.querySelector(`#chat .${QUESTION_PLACE}`);
    if (place ? place.contains(openCard) : openCard.parentElement?.id === 'form_sheld') {
        return;
    }
    const focused = openCard.contains(document.activeElement) ? document.activeElement : null;
    (place ?? document.getElementById('form_sheld')).prepend(openCard);
    focused instanceof HTMLElement && focused.focus({ preventScroll: true });
}

/**
 * Shows a button above the input of the chat while the question is out of view, because the reply waits for it.
 * @param {HTMLElement} card The question
 * @returns {() => void} Removes the button
 */
function createHint(card) {
    const onclick = () => card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const hint = create('button', { type: 'button', className: 'tool_ask_hint', hidden: true, onclick }, t`A question is waiting for you`);
    document.getElementById('form_sheld').prepend(hint);
    const observer = new IntersectionObserver(entries => {
        hint.hidden = entries.at(-1).isIntersecting;
    });
    observer.observe(card);
    return () => {
        observer.disconnect();
        hint.remove();
    };
}

/**
 * Asks the user something and waits for the answer. The question is shown in the message whose tool asks it.
 * @param {Question} question The question
 * @param {AbortSignal} signal Closes the question, for example when the user stops the reply
 * @returns {Promise<QuestionAnswer>} Answer. Rejects if the question was closed.
 */
export async function askUser(question, signal) {
    const previous = lastQuestion;
    const { promise: done, resolve: finish } = Promise.withResolvers();
    lastQuestion = previous.then(() => done);
    await previous;

    const { promise, resolve, reject } = Promise.withResolvers();
    const close = () => reject(signal.reason);
    let removeHint = () => { };
    try {
        signal.throwIfAborted();
        signal.addEventListener('abort', close, { once: true });
        const card = openCard = createCard(question, resolve);
        placeQuestion();
        removeHint = createHint(card);
        scrollChatToBottom({ waitForFrame: true });
        playMessageSound();

        // Does not interrupt the user while writing something
        const focused = document.activeElement;
        const isEmptyChatInput = focused instanceof HTMLTextAreaElement && focused.id === 'send_textarea' && !focused.value;
        const isWriting = focused?.matches('input, textarea, [contenteditable]') && !isEmptyChatInput;
        if (!isWriting) {
            // A question without fields is about something that will happen. No key may answer it by accident.
            const target = card.querySelector('.tool_ask_option:is(button), input, textarea') ?? card;
            /** @type {HTMLElement} */ (target).focus({ preventScroll: true });
        }
        return await promise;
    } finally {
        signal.removeEventListener('abort', close);
        removeHint();
        openCard?.remove();
        openCard = null;
        finish();
    }
}

/**
 * Gets what stays in the chat of a question. The answers of a form are left out, because chats are often shared.
 * @param {Question} question The question
 * @param {QuestionAnswer} answer The answer
 * @returns {AnsweredQuestion} Question and answer as text
 */
export function getAnsweredQuestion({ message, fields = [] }, { action, content }) {
    const [{ name = '', options = [] } = {}] = fields;
    const getLabel = value => typeof value === 'boolean' ? (value ? t`Yes` : t`No`) : options.find(option => option.value === value)?.label || String(value);
    const answer = fields.length === 1 ? [content?.[name] ?? []].flat().map(getLabel).join(', ') : '';
    return { question: message, answer: action === 'accept' ? answer : null };
}

/**
 * Asks the user a single question for a tool.
 * @param {object} question The question
 * @param {string} question.question What the user is asked
 * @param {(string|QuestionOption)[]} [question.options] What the user can pick
 * @param {boolean} [question.multiple] Whether the user can pick several options
 * @param {boolean} [question.freeText] Whether the user can write an own answer. Default: only if there are no options
 * @param {string} [question.placeholder] Hint inside the text field
 * @param {boolean} [question.isFormatted] Whether the question looks like a message of the chat
 * @param {string} source Who asks
 * @param {(question: Question) => Promise<QuestionAnswer>} ask Asks the user
 * @returns {Promise<string|string[]|null>} The value of the picked option or the own answer, a list if several can be picked. Null if the user skipped the question.
 */
export async function askForAnswer({ question, options = [], multiple = false, freeText = !options.length, placeholder = '', isFormatted = false }, source, ask) {
    const { action, content } = await ask({
        message: String(question),
        isFormatted,
        source,
        fields: [{
            name: 'answer',
            type: options.length ? 'choice' : 'text',
            options: options.map(option => typeof option === 'string' ? { value: option } : option),
            required: true,
            multiple,
            freeText,
            placeholder,
        }],
    });
    return action === 'accept' ? content.answer : null;
}
