import { getParsedUA, isMobile } from './RossAscends-mods.js';

const isFirefox = () => /firefox/i.test(navigator.userAgent);

function sanitizeInlineQuotationOnCopy() {
    // STRG+C, STRG+V on firefox leads to duplicate double quotes when inline quotation elements are copied.
    // To work around this, take the selection and transform <q> to <span> before calling toString().
    document.addEventListener('copy', function (event) {
        if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) {
            return;
        }

        const selection = window.getSelection();
        if (!selection.anchorNode?.parentElement.closest('.mes_text')) {
            return;
        }

        const range = selection.getRangeAt(0).cloneContents();
        const tempDOM = document.createDocumentFragment();

        /**
         * Process a node, transforming <q> elements to <span> elements and preserving children.
         * @param {Node} node Input node
         * @returns {Node} Processed node
         */
        function processNode(node) {
            if (node.nodeType === Node.ELEMENT_NODE && node.nodeName.toLowerCase() === 'q') {
                // Transform <q> to <span>, preserve children
                const span = document.createElement('span');

                [...node.childNodes].forEach(child => {
                    const processedChild = processNode(child);
                    span.appendChild(processedChild);
                });

                return span;
            } else {
                // Nested structures containing <q> elements are unlikely
                return node.cloneNode(true);
            }
        }

        [...range.childNodes].forEach(child => {
            const processedChild = processNode(child);
            tempDOM.appendChild(processedChild);
        });

        const newRange = document.createRange();
        newRange.selectNodeContents(tempDOM);

        event.preventDefault();
        event.clipboardData.setData('text/plain', newRange.toString());
    });
}

function addSafariPatch() {
    const userAgent = getParsedUA();
    console.debug('User Agent', userAgent);
    const isMobileSafari = /iPad|iPhone|iPod/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isDesktopSafari = userAgent?.browser?.name === 'Safari' && userAgent?.platform?.type === 'desktop';
    const isIOS = userAgent?.os?.name === 'iOS';

    if (isIOS || isMobileSafari || isDesktopSafari) {
        document.body.classList.add('safari');
    }
}

// Some keyboards shrink only the visual viewport and then pan it to the caret.
function keepChatInputVisible() {
    const viewport = window.visualViewport;
    const panel = document.getElementById('sheld');
    const input = document.getElementById('send_textarea');
    if (!viewport || !panel || !input) return;

    const mobile = window.matchMedia('(max-width: 1000px) and (pointer: coarse)');
    let frame = 0;
    function restore() {
        if (!panel.classList.contains('keyboard-overlay')) return;
        panel.style.removeProperty('--keyboard-panel-height');
        panel.classList.remove('keyboard-overlay');
    }
    function update() {
        frame = 0;
        if (!mobile.matches || Math.abs(viewport.scale - 1) > 0.02 || document.activeElement !== input
            || document.body.matches('.movingUI, .waifuMode') || panel.matches('.resizing, [data-dragged="true"]')
            || panel.style.height || panel.style.top) return restore();

        const body = document.body.getBoundingClientRect();
        const bottom = viewport.offsetTop + viewport.height;
        // Ignore toolbar movement and browsers that already resized the layout.
        if (body.height - viewport.height < 100 || body.bottom - bottom <= 2) return restore();
        const available = Math.floor(bottom - panel.getBoundingClientRect().top);
        if (available <= input.offsetHeight) return restore();
        panel.style.setProperty('--keyboard-panel-height', available + 'px');
        panel.classList.add('keyboard-overlay');
    }
    function schedule() {
        if (!frame) frame = requestAnimationFrame(update);
    }
    function focus() {
        if (!mobile.matches) return;
        viewport.addEventListener('resize', schedule);
        viewport.addEventListener('scroll', schedule);
        schedule();
    }
    // Let chat controls take focus, but don't resize the scrolling chat under the pointer.
    // Touch taps also dispatch mousedown before the focus change.
    const chat = document.getElementById('chat');
    let chatPress = false;
    chat?.addEventListener('mousedown', event => {
        if (event.button !== 0 || document.activeElement !== input || !panel.classList.contains('keyboard-overlay')) return;
        chatPress = true;
        const controller = new AbortController();
        const { signal } = controller;
        function finish() {
            controller.abort();
            chatPress = false;
            // Recheck focus after mouseup and click, including releases outside the chat.
            if (document.activeElement !== input) schedule();
        }
        for (const type of ['mouseup', 'pointercancel', 'pointerdown', 'dragstart', 'keydown']) {
            window.addEventListener(type, finish, { capture: true, signal });
        }
        window.addEventListener('blur', finish, { signal });
        chat.addEventListener('scroll', finish, { signal });
    }, true);
    // Blur would move the pressed action before mouseup. The wand is added asynchronously.
    const form = document.getElementById('send_form');
    const menus = '#options_button, #extensionsMenuButton';
    const actions = [
        menus, '#send_but', '#mes_continue', '#mes_impersonate', '#mes_stop', '#file_form_reset',
        '#rightSendForm > div.stscript_btn', '#leftSendForm > div.interactable[data-action-id]',
        '#qr--bar .qr--buttons > div.qr--button.menu_button',
    ].join(', ');
    form?.addEventListener('mousedown', event => {
        if (event.button !== 0 || document.activeElement !== input || !panel.classList.contains('keyboard-overlay')) return;
        if (!(event.target instanceof Element)) return;
        // Stop at nested controls rather than treating them as part of the surrounding action.
        const control = event.target.closest(`${actions}, input, textarea, select, button, a[href], [contenteditable], [tabindex], [role]`);
        if (control?.matches(actions)) event.preventDefault();
    });
    // Give menu triggers their usual focus once the click target is fixed, before positioning the popup.
    form?.addEventListener('click', event => {
        if (document.activeElement !== input || !panel.classList.contains('keyboard-overlay')) return;
        const trigger = event.target instanceof Element && event.target.closest(menus);
        if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    }, true);
    input.addEventListener('focus', focus);
    if (document.activeElement === input) focus();
    mobile.addEventListener('change', () => {
        if (document.activeElement === input) mobile.matches ? focus() : restore();
    });
    input.addEventListener('blur', () => {
        viewport.removeEventListener('resize', schedule);
        viewport.removeEventListener('scroll', schedule);
        cancelAnimationFrame(frame);
        frame = 0;
        if (!chatPress) restore();
    });
}

function applyBrowserFixes() {
    keepChatInputVisible();
    if (isFirefox()) {
        sanitizeInlineQuotationOnCopy();
    }

    if (isMobile()) {
        const fixFunkyPositioning = () => {
            if (isFirefox()) {
                const active = document.activeElement;
                if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
                    // The positioning hack below breaks GBoard candidate replacement
                    // in Firefox Mobile on Android.
                    return;
                }
            }
            console.debug('[Mobile] Device viewport change detected.');
            document.documentElement.style.position = 'fixed';
            requestAnimationFrame(() => document.documentElement.style.position = '');
        };
        window.addEventListener('resize', fixFunkyPositioning);
        window.addEventListener('orientationchange', fixFunkyPositioning);
    }

    addSafariPatch();
}

export { isFirefox, applyBrowserFixes };
