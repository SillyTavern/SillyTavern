/** Tags and origin markers. Both look like the ones SillyTavern already has. */
import { t, translate } from '../i18n.js';
import { appendTagToList } from '../tags.js';
import { h, icon } from './dom.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */
/** @typedef {import('./catalog.js').LibraryTag} LibraryTag */

/** Where an extension comes from, marked like slash commands and macros. */
export const getOrigins = () => ({
    core: { label: t`Built-in`, title: t`Built-in: comes with SillyTavern`, logo: true },
    official: { label: t`Official`, title: t`Official: made by the SillyTavern organization`, logo: true },
    third: { label: t`Third-party`, title: t`Third-party: made by somebody else`, logo: false },
});

/** @param {LibraryItem} item */
export function createMarker(item) {
    const origin = getOrigins()[item.origin];
    return h('span', { class: `extlib-marker extlib-${item.origin}`, title: origin.title, role: 'img', 'aria-label': origin.label },
        origin.logo ? h('img', { src: '/favicon.ico', alt: '' }) : null, icon('fa-cubes'));
}

// When there is no room for all of them, the more telling ones come first
const USES_ORDER = ['interface-only', 'commands', 'function-tools', 'changes-prompt', 'world-info', 'own-requests', 'macros', 'wand-menu'];

/**
 * @param {string[]} keys
 * @param {Record<string, LibraryTag>} tags
 * @returns {string[]} Purposes first, then what it adds or uses. Tags nobody described are at the end
 */
export function sortTags(keys, tags) {
    const place = key => !tags[key] ? 1000 : tags[key].group === 'purpose' ? 0 : 1 + (USES_ORDER.indexOf(key) + 1 || 100);
    return [...keys].sort((a, b) => place(a) - place(b));
}

/**
 * @param {string[]} keys
 * @param {Record<string, LibraryTag>} tags
 * @param {object} [options]
 * @param {number} [options.letters] Roughly how many letters fit on one line. What does not fit is counted at the end
 * @param {(key: string) => void} [options.onToggle] Makes the tags buttons
 * @param {Set<string>} [options.chosen] Tags that are switched on
 */
export function createChips(keys, tags, { letters = Infinity, onToggle, chosen } = {}) {
    const list = h('span', { class: `tags ${chosen?.size ? 'extlib-some' : ''}` });
    const nameOf = key => translate(tags[key]?.name ?? key);
    // Every tag also needs its frame, which is about three letters wide
    const size = key => nameOf(key).length + 3;
    let shown = 0;
    let left = letters;
    while (shown < keys.length && (left -= size(keys[shown])) >= (shown < keys.length - 1 ? 4 : 0)) shown++;

    for (const key of keys.slice(0, shown)) {
        const tag = tags[key];
        appendTagToList($(list), { id: `extlib-tag-${key}`, name: nameOf(key), color: tag?.color ?? '', color2: tag?.color2 ?? '', title: tag?.description ? translate(tag.description) : '' },
            { action: onToggle ? () => onToggle(key) : undefined, skipExistsCheck: true });
        const element = list.lastElementChild;
        if (!chosen) element.removeAttribute('id');
        if (!onToggle) continue;
        element.classList.add('extlib-toggle', 'interactable');
        element.setAttribute('role', 'button');
        element.setAttribute('tabindex', '0');
        if (chosen) element.setAttribute('aria-pressed', String(chosen.has(key)));
        // SillyTavern already handles Enter for everything interactable
        element.addEventListener('keydown', event => {
            if (event.key !== ' ') return;
            event.preventDefault();
            onToggle(key);
        });
    }
    if (shown < keys.length) list.append(h('span', { class: 'tag extlib-more', title: keys.slice(shown).map(nameOf).join(', ') }, `+${keys.length - shown}`));
    return list;
}
