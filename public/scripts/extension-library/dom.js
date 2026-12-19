/** Small helpers to build the library out of elements. */

/**
 * Creates an element. Text is always added as text, never as HTML.
 * @param {string} tag
 * @param {Record<string, any>} [props] Attributes, and listeners as `onclick` and so on. Empty values are left out
 * @param {...any} children Elements, texts or nested arrays of them. Empty values are left out
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
        else element.setAttribute(key, value === true ? '' : value);
    }
    element.append(...children.flat(9).filter(x => x !== null && x !== undefined && x !== false));
    return element;
}

/**
 * @param {string} name Font Awesome class
 * @param {string} [label] Only if the icon says something the text next to it does not
 */
export const icon = (name, label) => h('i', { class: `fa-solid ${name}`, ...label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': 'true' } });

export const button = (label, onclick, props = {}) => h('button', { type: 'button', ...props, class: `menu_button ${props.class ?? ''}`, onclick }, label);

export const link = (label, href) => h('a', { href, target: '_blank', rel: 'noreferrer noopener' }, label);

/**
 * Shows `code` and **bold** words, such as the name of a button. Everything else stays as it is written.
 * @param {string} text
 */
export const prose = text => text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, i) => {
    if (i % 2 === 0) return part;
    return part.startsWith('`') ? h('code', {}, part.slice(1, -1)) : h('strong', {}, part.slice(2, -2));
});

const numbers = new Intl.NumberFormat();
export const formatNumber = value => numbers.format(value);

export const formatDate = value => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * @param {string|number} value A date in the past
 * @returns {string} For example "3 days ago"
 */
export function formatAge(value) {
    const days = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / (24 * 60 * 60 * 1000)));
    const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    if (days < 45) return format.format(-days, 'day');
    return days < 540 ? format.format(-Math.round(days / 30.4), 'month') : format.format(-Math.round(days / 365), 'year');
}

/**
 * Whether something may move. An animation that starts on an element that is not displayed
 * stays at its first frame in Chromium and Firefox, so it could leave it invisible.
 * @param {Element} element
 */
export const canAnimate = element => !matchMedia('(prefers-reduced-motion: reduce)').matches && element.getClientRects().length > 0;

export const isNarrow = () => matchMedia('(max-width: 760px)').matches;
