const initialized = new WeakSet();
const columnSelector = '#extensions_settings, #extensions_settings2';
const headerSelector = `:is(${columnSelector}) .inline-drawer-header`;
const excluded = [
    '.inline-drawer-content', '.inline-drawer-icon', '.menu_button', '.text_pole',
    'input', 'textarea', 'select', '[contenteditable]', '[role="textbox"]', '.masked-secret',
    '[hidden]', '.hidden', '[inert]', '[aria-hidden="true" i]',
    '[disabled]', '.disabled', '.extension_disabled', '[aria-disabled="true" i]',
].join(', ');

function isVisible(element) {
    if (element.checkVisibility) return element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
    if (!element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') return false;
    for (let node = element; node; node = node.parentElement) {
        if (getComputedStyle(node).opacity === '0') return false;
    }
    return true;
}

function getHeaderLabel(header) {
    if (header.closest(excluded) || !isVisible(header)) return '';

    // Read only the title, never badges or arbitrary sibling/descendant text.
    const title = header.querySelector(':scope > :is(b, strong, h1, h2, h3, h4, h5, h6), :scope > div > :is(b, strong)');
    const label = title?.querySelector(':scope > span[data-i18n]:first-child') ?? title ?? header;
    if (label.closest(excluded) || !isVisible(label)) return '';
    for (let node = label; node && !node.matches(columnSelector); node = node.parentElement) {
        const css = getComputedStyle(node);
        const security = css.getPropertyValue('-webkit-text-security');
        // Computed brightness(150%) is brightness(1.5). Allow only a single non-dimming filter.
        if (css.filter && css.filter !== 'none' && !/^brightness\([1-9]\d*(?:\.\d+)?\)$/.test(css.filter)) return '';
        if ([security, css.clipPath, css.maskImage].some(value => value && value !== 'none')
            || css.clip !== 'auto' || css.fontSize === '0px' || css.color === 'rgba(0, 0, 0, 0)') return '';
    }
    return Array.from(label.childNodes).filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent).join('').replace(/\s+/g, ' ').trim();
}

function focusHeader(header) {
    // Most drawers use a div. Leave the extension's tab order and existing tabindex alone.
    if (header.tabIndex < 0 && !header.hasAttribute('tabindex')) {
        header.tabIndex = -1;
        header.addEventListener('blur', () => {
            if (header.getAttribute('tabindex') === '-1') header.removeAttribute('tabindex');
        }, { once: true });
    }
    header.focus({ preventScroll: true });
    header.scrollIntoView({ block: 'center', inline: 'nearest' });
}

/** Bind local drawer navigation once per Extensions search strip. */
export function initExtensionSearch() {
    const bar = document.getElementById('extension_search_bar');
    const input = document.getElementById('extension_search');
    const results = document.getElementById('extension_search_results');
    if (!bar || !(input instanceof HTMLInputElement) || !results || initialized.has(input)) return;
    initialized.add(input);

    // Rebuilding the list during keyboard navigation would steal focus. Only watch while typing.
    const observer = new MutationObserver(changes => {
        if (changes.some(({ target }) => {
            const element = target instanceof Element ? target : target.parentElement;
            return !element?.closest('.inline-drawer-content');
        })) search();
    });

    function search() {
        const query = input.value.trim().toLocaleLowerCase();
        if (!query) {
            observer.disconnect();
            results.replaceChildren();
            return;
        }

        const buttons = [];
        for (const header of document.querySelectorAll(headerSelector)) {
            const label = getHeaderLabel(header);
            if (!label.toLocaleLowerCase().includes(query)) continue;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu_button';
            button.textContent = label;
            button.addEventListener('click', () => {
                // A panel may have changed while the user was tabbing through the results.
                if (!header.isConnected || !header.matches(headerSelector) || getHeaderLabel(header) !== label) {
                    input.focus();
                    return;
                }
                focusHeader(header);
            });
            buttons.push(button);
        }
        results.replaceChildren(...buttons);
        if (!buttons.length) results.textContent = results.dataset.empty;

        if (document.activeElement === input) {
            for (const column of document.querySelectorAll(columnSelector)) {
                observer.observe(column, {
                    subtree: true, childList: true, characterData: true,
                    attributeFilter: ['hidden', 'disabled', 'inert', 'aria-hidden', 'aria-disabled', 'class', 'style'],
                });
            }
        }
    }

    input.addEventListener('input', search);
    input.addEventListener('focus', search);
    input.addEventListener('blur', () => observer.disconnect());
    bar.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !input.value) return;
        event.stopPropagation();
        if (event.isComposing) return;
        event.preventDefault();
        input.value = '';
        search();
        input.focus();
    });
}
