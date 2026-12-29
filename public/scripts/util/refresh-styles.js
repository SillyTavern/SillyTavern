import { replaceDynamicFocusStyles } from '../dynamic-styles.js';

const LOAD_TIMEOUT = 15000;

/**
 * Fetch a fresh copy of the page's own stylesheets, keeping their cascade
 * order and leaving extension styles and inline theme overrides alone.
 * @returns {Promise<void>}
 */
export async function refreshStyles() {
    const version = Date.now().toString();
    /** @type {HTMLLinkElement[]} */
    const links = Array.from(document.head.querySelectorAll('link[rel="stylesheet"][data-refreshable]'));
    const pairs = links.filter(link => !link.disabled && new URL(link.href).origin === location.origin).map(link => {
        const source = link.href;
        const url = new URL(source);
        url.searchParams.set('v', version);
        const next = /** @type {HTMLLinkElement} */ (link.cloneNode(false));
        next.href = url.href;
        next.media = 'not all';
        next.removeAttribute('data-refreshable');
        next.setAttribute('data-refresh-staged', '');
        return { link, next, source };
    });

    let timer;
    try {
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Stylesheet request timed out')), LOAD_TIMEOUT);
        });
        const loads = pairs.map(({ link, next }) => new Promise((resolve, reject) => {
            next.onload = () => resolve(undefined);
            next.onerror = () => reject(new Error('Stylesheet request failed'));
            link.after(next);
        }));
        await Promise.race([Promise.all(loads), timeout]);

        // A second refresh or another owner may have replaced a link while loading.
        if (pairs.some(({ link, next, source }) => !link.isConnected || !next.isConnected || link.disabled || link.href !== source)) {
            throw new Error('Stylesheets changed during reload');
        }
        replaceDynamicFocusStyles(pairs);
        for (const { link, next } of pairs) {
            next.removeAttribute('data-refresh-staged');
            next.media = link.media;
            next.setAttribute('data-refreshable', '');
            link.remove();
        }
    } catch (error) {
        for (const { next } of pairs) {
            next.remove();
        }
        throw error;
    } finally {
        clearTimeout(timer);
        for (const { next } of pairs) {
            next.onload = next.onerror = null;
        }
    }
}
