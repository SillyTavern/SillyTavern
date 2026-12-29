import { resetScrollHeight } from '../utils.js';

const initialized = new WeakSet();
const drawerSelector = '#extensions_settings .inline-drawer, #extensions_settings2 .inline-drawer';

function getDrawerTitle(drawer) {
    const header = drawer.querySelector(':scope > .inline-drawer-header');
    const title = header?.querySelector('b, strong, h1, h2, h3, h4, h5, h6') ?? header;
    return title?.textContent.trim() ?? '';
}

/** Bind title filtering once per Extensions search input. */
export function initExtensionSearch() {
    const input = document.getElementById('extension_search');
    if (!(input instanceof HTMLInputElement) || initialized.has(input)) return;
    initialized.add(input);

    function filterDrawers() {
        const query = input.value.trim().toLowerCase();
        const revealed = [];
        for (const drawer of document.querySelectorAll(drawerSelector)) {
            if (drawer.parentElement.closest('.inline-drawer')) continue;
            const matches = !query || getDrawerTitle(drawer).toLowerCase().includes(query);
            if (matches && drawer.classList.contains('extension_search_hidden')) revealed.push(drawer);
            drawer.classList.toggle('extension_search_hidden', !matches);
        }

        // Reopening the navbar can reset hidden textareas to 3px on the fallback path.
        if (!CSS.supports('field-sizing', 'content')) {
            for (const drawer of revealed) {
                for (const textarea of drawer.querySelectorAll('textarea.autoSetHeight')) {
                    if (textarea.getClientRects().length) resetScrollHeight(textarea);
                }
            }
        }
    }

    input.addEventListener('input', filterDrawers);
    input.addEventListener('focus', filterDrawers);
    input.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !input.value) return;
        event.stopPropagation();
        if (event.isComposing) return;
        event.preventDefault();
        input.value = '';
        filterDrawers();
    });
}
