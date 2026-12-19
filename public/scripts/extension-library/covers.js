/**
 * Cover pictures. A picture from the author wins. Without one there is a drawing,
 * made from the purpose, the name and the icon of an extension.
 */
import { h, icon } from './dom.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */
/** @typedef {import('./catalog.js').LibraryTag} LibraryTag */

const DEFAULT_HUE = 250;

function s(tag, props = {}, ...children) {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(props)) element.setAttribute(key, value);
    element.append(...children.flat());
    return element;
}
const bar = (x, y, width, height, fill, opacity = 1, rx = height / 2) => s('rect', { x, y, width, height, rx, fill, opacity });
const dot = (cx, cy, r, fill, opacity = 1) => s('circle', { cx, cy, r, fill, opacity });
const line = (d, stroke, width = 2, opacity = 1) => s('path', { d, stroke, 'stroke-width': width, fill: 'none', opacity, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
const shape = (d, fill, opacity = 1) => s('path', { d, fill, opacity });
const person = (x, y, size, fill, opacity) => s('g', { opacity }, dot(x, y, size * .42, fill), shape(`M${x - size} ${y + size * 2}a${size} ${size * 1.35} 0 0 1 ${size * 2} 0z`, fill));
const range = n => Array.from({ length: n }, (_, i) => i);

/**
 * Random numbers that are always the same for the same text, so a drawing does not change.
 * @param {string} text
 * @returns {(min: number, max: number) => number}
 */
function createDice(text) {
    let seed = 2166136261;
    for (const char of text) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
    return (min, max) => {
        seed = Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x6D2B79F5 | 0;
        return min + ((seed >>> 0) % 1000) / 1000 * (max - min);
    };
}

/**
 * @param {string} [color] As `#rrggbb`
 * @returns {number} Its hue in the OKLCH color space, which the drawings use
 */
function getHue(color) {
    if (!color) return DEFAULT_HUE;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
    const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
    const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
    const k = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
    const hue = Math.atan2(.0259040371 * l + .7827717662 * m - .8086757660 * k, 1.9779984951 * l - 2.4285922050 * m + .4505937099 * k);
    return Math.round((hue * 180 / Math.PI + 360) % 360);
}

/**
 * One scene for each purpose, on a canvas of 320 x 180. `r` moves its parts, `c` has the colors.
 * @type {Record<string, (r: (min: number, max: number) => number, c: {deep: string, mid: string, light: string, pick: number}) => any[]>}
 */
const SCENES = {
    memory: (r, c) => range(9).map(i => {
        const hit = i === Math.floor(c.pick);
        return bar(100 + r(0, 26), 14 + i * 18, r(90, 180), 8, hit ? c.light : c.mid, hit ? 1 : .25 + i * .085);
    }),
    appearance: (r, c) => {
        const [x, y] = [r(130, 200), r(58, 110)];
        return [bar(70, 24, 226, 134, c.mid, .55, 9), bar(78, 46, x - 86, 104, c.mid, 1, 5), bar(x, 46, 288 - x, y - 52, c.light, .9, 5), bar(x, y, 288 - x, 150 - y, c.mid, 1, 5), range(3).map(i => dot(82 + i * 11, 35, 3, c.light, .8))];
    },
    scenes: (r, c) => [
        dot(r(120, 270), r(40, 66), r(20, 30), c.light, .85),
        shape(`M0 ${r(118, 134)}Q90 ${r(90, 120)} 180 ${r(118, 134)}T320 ${r(110, 130)}V180H0z`, c.mid, .6),
        person(r(120, 150), 92, 34, c.mid, 1), person(r(215, 250), 84, 38, c.deep, .92),
    ],
    characters: (r, c) => range(4).map(i => {
        const x = 108 + i * 46;
        return s('g', { transform: `rotate(${(i - 1.5) * 7 + r(-3, 3)} ${x + 28} 180)` }, bar(x, 34, 62, 108, i === Math.floor(c.pick) % 4 ? c.light : c.mid, 1, 8), person(x + 31, 74, 18, c.deep, .55));
    }),
    audio: (r, c) => range(26).map(i => {
        const size = Math.abs(Math.sin(i / 3.1 + c.pick)) * r(50, 120) + 8;
        return bar(74 + i * 9, 90 - size / 2, 5, size, i / 26 < c.pick / 9 ? c.light : c.mid);
    }),
    images: (r, c) => [
        bar(84, 22, 206, 136, c.mid, .55, 8), dot(r(220, 264), r(48, 66), 13, c.light),
        shape(`M92 150L${r(130, 160)} ${r(64, 86)}L${r(184, 200)} 150z`, c.mid), shape(`M${r(150, 166)} 150L${r(206, 232)} ${r(84, 100)}L282 150z`, c.light, .75),
    ],
    guidance: (r, c) => [range(4).map(i => {
        const y = 28 + i * 41 + r(-7, 7);
        const hit = i === Math.floor(c.pick) % 4;
        return [line(`M88 90C160 90 170 ${y} 248 ${y}`, hit ? c.light : c.mid, hit ? 5 : 3), dot(256, y, hit ? 10 : 7, hit ? c.light : c.mid)];
    }), dot(88, 90, 11, c.light)],
    prompt: (r, c) => range(7).map(i => {
        const y = 22 + i * 21;
        const hit = i === Math.floor(c.pick) % 7;
        return [hit ? bar(92, y - 5, 204, 19, c.mid, .7, 4) : null, bar(100, y, 26, 8, hit ? c.light : c.mid), bar(134, y, r(60, 150), 8, hit ? c.light : c.mid, hit ? 1 : .6)];
    }),
    scripting: (r, c) => [
        line('M122 30q-18 0-18 20v22q0 18-14 18q14 0 14 18v22q0 20 18 20', c.light, 7), line('M262 30q18 0 18 20v22q0 18 14 18q-14 0-14 18v22q0 20-18 20', c.light, 7),
        range(4).map(i => bar(136 + (i % 2) * 14, 44 + i * 26, r(50, 94), 9, c.mid)),
    ],
    chats: (r, c) => range(4).map(i => {
        const width = r(90, 150);
        return i % 2 ? bar(294 - width, 18 + i * 38, width, 28, c.light, .85, 12) : bar(84, 18 + i * 38, width, 28, c.mid, 1, 12);
    }),
    connected: (r, c) => [
        dot(196, 90, 62, c.mid, .45), [62, 36, 10].map(x => s('ellipse', { cx: 196, cy: 90, rx: x, ry: 62, fill: 'none', stroke: c.mid, 'stroke-width': 3 })), line('M134 90H258M144 58H248M144 122H248', c.mid, 3),
        range(3).map(() => {
            const [x, y] = [r(110, 282), r(26, 150)];
            return [line(`M196 90L${x} ${y}`, c.light, 2, .8), dot(x, y, 7, c.light)];
        }), dot(196, 90, 8, c.light),
    ],
    games: (r, c) => range(28).map(i => {
        const [x, y] = [88 + (i % 7) * 30, 30 + Math.floor(i / 7) * 30];
        return [bar(x, y, 30, 30, c.mid, (i + Math.floor(i / 7)) % 2 ? .9 : .35, 0), r(0, 1) > .72 ? dot(x + 15, y + 15, 9, r(0, 1) > .5 ? c.light : c.deep) : null];
    }),
};

/** The purposes of an extension that there is a scene for */
const getPurposes = item => item.tags.filter(x => Object.hasOwn(SCENES, x));

function createDrawing(item, tags) {
    const [first, second] = getPurposes(item);
    const hue = getHue(tags[first]?.color);
    const r = createDice(item.id);
    const colors = { deep: `oklch(0.2 0.05 ${hue})`, mid: `oklch(0.48 0.1 ${hue})`, light: `oklch(0.83 0.1 ${second ? getHue(tags[second]?.color) : hue})`, pick: r(1, 8) };
    return s('svg', { viewBox: '0 0 320 180', preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true' },
        s('rect', { width: 320, height: 180, fill: `oklch(0.28 0.06 ${hue})` }), SCENES[first](r, colors).flat(3).filter(Boolean));
}

/** Without a purpose there is nothing to draw, so the name becomes the picture. */
function createNameplate(item) {
    const hue = Math.round(createDice(item.name)(0, 360));
    return h('span', { class: 'extlib-cover extlib-nameplate', style: `--hue:${hue}`, 'aria-hidden': 'true' }, h('span', {}, item.name));
}

const createFallback = (item, tags) => getPurposes(item).length
    ? h('span', { class: 'extlib-cover' }, createDrawing(item, tags), h('span', { class: 'extlib-emblem' }, icon(item.icon || 'fa-cubes')))
    : createNameplate(item);

/**
 * A picture from a list. It is loaded without cookies, and without telling the server where it is shown.
 * @param {string} src
 * @param {string} alt
 * @param {(image: HTMLElement) => void} onFail
 */
export function createPicture(src, alt, onFail) {
    const image = h('img', { alt, loading: 'lazy', decoding: 'async', crossorigin: 'anonymous', referrerpolicy: 'no-referrer', onerror: () => onFail(image) });
    // Last, so that everything above already applies to the request
    image.setAttribute('src', src);
    return image;
}

/**
 * A 16:9 cover.
 * @param {LibraryItem} item
 * @param {Record<string, LibraryTag>} tags
 * @param {boolean} pictures Whether pictures may be loaded
 */
export function createCover(item, tags, pictures) {
    if (!item.cover || !pictures) return createFallback(item, tags);
    const cover = h('span', { class: `extlib-cover ${item.coverContain ? 'extlib-contain' : ''}` });
    cover.append(createPicture(item.cover, '', () => cover.replaceWith(createFallback(item, tags))));
    return cover;
}

/**
 * The small square in the list.
 * @param {LibraryItem} item
 * @param {Record<string, LibraryTag>} tags
 */
export function createTile(item, tags) {
    const color = tags[getPurposes(item)[0]]?.color;
    return h('span', { class: 'extlib-tile', style: color ? `--hue:${getHue(color)};--tint:.09` : null }, icon(item.icon || 'fa-cubes'));
}
