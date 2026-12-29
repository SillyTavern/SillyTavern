import { saveSettingsDebounced } from '../script.js';
import { power_user } from './power-user.js';
import { isMobile } from './RossAscends-mods.js';

const MIN_SIDE = 100;
const MAX_VIEWPORTS = 4; // how far past the screen size the image may be zoomed
const KEEP_VISIBLE = 60; // px of the popup that must stay on screen
const HANDLES = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/**
 * Lets the zoomed avatar popup be dragged, resized from its edges, and zoomed with
 * the wheel or a pinch. The aspect ratio is kept, so the image is never cropped or stretched.
 * @param {JQuery} $popup The .zoomed_avatar element, already attached to the document.
 */
export function makeZoomedAvatarInteractive($popup) {
    const popup = /** @type {HTMLElement} */ ($popup[0]);
    const img = popup.querySelector('img');
    const controls = /** @type {HTMLElement} */ (popup.querySelector('.panelControlBar'));
    const pointers = new Map();
    let gesture = null;

    for (const direction of HANDLES) {
        const handle = document.createElement('div');
        handle.className = `zoomed_avatar_handle ${direction}`;
        handle.dataset.direction = direction;
        popup.appendChild(handle);
    }

    const shouldPersist = () => power_user.movingUI && !isMobile();
    const ratio = () => (img.naturalWidth / img.naturalHeight) || (img.offsetWidth / img.offsetHeight) || 1;

    function apply({ left, top, width, height }) {
        left = clamp(left, KEEP_VISIBLE - width, window.innerWidth - KEEP_VISIBLE);
        top = clamp(top, KEEP_VISIBLE - height, window.innerHeight - KEEP_VISIBLE);
        Object.assign(popup.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
        // Keep the close button on screen when the image is larger than the window
        controls.style.top = `${Math.max(5, 5 - top)}px`;
        controls.style.right = `${Math.max(5, left + width - window.innerWidth + 5)}px`;
    }

    /** Swaps the stylesheet's responsive layout for explicit pixel geometry. */
    function detach() {
        const { left, top, width } = popup.getBoundingClientRect();
        popup.classList.add('zoomed_avatar_adjusted');
        popup.style.setProperty('max-width', 'none', 'important');
        popup.style.setProperty('max-height', 'none', 'important');
        Object.assign(popup.style, { transform: 'none', margin: '0', right: 'auto', bottom: 'auto' });
        apply({ left, top, width, height: width / ratio() });
    }

    /** Width limited to sensible sizes, expressed for the image's aspect ratio. */
    function limitWidth(width) {
        const r = ratio();
        const min = Math.max(MIN_SIDE, MIN_SIDE * r);
        const max = Math.min(window.innerWidth * MAX_VIEWPORTS, window.innerHeight * MAX_VIEWPORTS * r);
        return clamp(width, min, Math.max(min, max));
    }

    /** Scales the popup so that the point under (fromX, fromY) ends up under (toX, toY). */
    function zoom(rect, factor, fromX, fromY, toX = fromX, toY = fromY) {
        const width = limitWidth(rect.width * factor);
        const scale = width / rect.width;
        apply({
            left: toX - (fromX - rect.left) * scale,
            top: toY - (fromY - rect.top) * scale,
            width,
            height: width / ratio(),
        });
    }

    /** Records where the current drag, resize or pinch starts from. */
    function startGesture(direction = '') {
        const points = [...pointers.values()];
        gesture = { rect: popup.getBoundingClientRect(), direction, points: points.map(p => ({ ...p })) };
    }

    const middle = ([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const distance = ([a, b]) => Math.hypot(a.x - b.x, a.y - b.y) || 1;

    popup.addEventListener('pointerdown', (e) => {
        const target = /** @type {HTMLElement} */ (e.target);
        if (e.button !== 0 || target.closest('.dragClose')) return;
        e.preventDefault();
        popup.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (!popup.classList.contains('zoomed_avatar_adjusted')) detach();
        startGesture(pointers.size === 1 ? target.dataset.direction : '');
    });

    popup.addEventListener('pointermove', (e) => {
        if (!pointers.has(e.pointerId)) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const { rect, direction, points } = gesture;
        const current = [...pointers.values()];

        if (current.length >= 2) {
            const from = middle(points);
            const to = middle(current);
            zoom(rect, distance(current) / distance(points), from.x, from.y, to.x, to.y);
            return;
        }

        const dx = current[0].x - points[0].x;
        const dy = current[0].y - points[0].y;

        if (!direction) {
            apply({ left: rect.left + dx, top: rect.top + dy, width: rect.width, height: rect.height });
            return;
        }

        // Turn the pointer movement into a width change, following whichever axis moved more
        const byX = direction.includes('e') ? dx : direction.includes('w') ? -dx : 0;
        const byY = (direction.includes('s') ? dy : direction.includes('n') ? -dy : 0) * ratio();
        const width = limitWidth(rect.width + (Math.abs(byX) > Math.abs(byY) ? byX : byY));
        const height = width / ratio();
        apply({
            left: direction.includes('w') ? rect.right - width : rect.left,
            top: direction.includes('n') ? rect.bottom - height : rect.top,
            width,
            height,
        });
    });

    function save() {
        if (!shouldPersist()) return;
        const { left, top, width, height } = popup.getBoundingClientRect();
        power_user.movingUIState[popup.id] = { left, top, width, height, right: 'auto', bottom: 'auto', margin: 'unset' };
        saveSettingsDebounced();
    }

    function endPointer(e) {
        if (!pointers.delete(e.pointerId)) return;
        if (pointers.size) startGesture(); // one finger lifted after a pinch: carry on dragging
        else save();
    }
    popup.addEventListener('pointerup', endPointer);
    popup.addEventListener('pointercancel', endPointer);

    // Mouse wheel, and touchpad pinch (which browsers report as ctrl + wheel)
    popup.addEventListener('wheel', (e) => {
        e.preventDefault();
        if (!popup.classList.contains('zoomed_avatar_adjusted')) detach();
        const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
        const factor = Math.exp(-clamp(pixels, -100, 100) * (e.ctrlKey ? 0.01 : 0.0015));
        zoom(popup.getBoundingClientRect(), factor, e.clientX, e.clientY);
        save();
    }, { passive: false });

    // Restore the geometry saved by Moving UI
    if (shouldPersist() && power_user.movingUIState[popup.id]?.width) {
        const restore = () => detach();
        img.complete ? restore() : img.addEventListener('load', restore, { once: true });
    }
}
