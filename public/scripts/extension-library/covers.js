/** Cover pictures and list icons for the extension library. */
import { srgbToOklch } from '../util/ThemeGenerator.js';
import { h, icon } from './dom.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */
/** @typedef {import('./catalog.js').LibraryTag} LibraryTag */

/**
 * @param {string} color As `#rrggbb`
 * @returns {number} Its hue in the OKLCH color space
 */
function getHue(color) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    const { h: hue } = srgbToOklch(r, g, b);
    return Math.round((hue * 180 / Math.PI + 360) % 360);
}

/** @param {LibraryItem} item */
function createFallback(item) {
    return h('span', { class: 'extlib-cover extlib-placeholder' }, icon(item.icon || 'fa-cubes'));
}

/**
 * A picture of an extension.
 * @param {string} src
 * @param {string} alt
 * @param {(image: HTMLElement) => void} onFail
 */
export function createPicture(src, alt, onFail) {
    const image = h('img', { src, alt, decoding: 'async', onerror: () => onFail(image) });
    return image;
}

/**
 * A 16:9 cover.
 * @param {LibraryItem} item
 * @param {Record<string, LibraryTag>} tags
 * @param {boolean} pictures Whether pictures are wanted
 */
export function createCover(item, tags, pictures) {
    if (!item.cover || !pictures) return createFallback(item);
    const cover = h('span', { class: `extlib-cover ${item.coverContain ? 'extlib-contain' : ''}` });
    cover.append(createPicture(item.cover, '', () => cover.replaceWith(createFallback(item))));
    return cover;
}

/**
 * The small square in the list.
 * @param {LibraryItem} item
 * @param {Record<string, LibraryTag>} tags
 */
export function createTile(item, tags) {
    const color = item.tags.map(key => tags[key]).find(tag => tag?.group === 'purpose')?.color;
    return h('span', { class: 'extlib-tile', style: color ? `--hue:${getHue(color)};--tint:.09` : null }, icon(item.icon || 'fa-cubes'));
}
