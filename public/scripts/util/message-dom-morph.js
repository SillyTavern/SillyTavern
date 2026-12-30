import { morphdom } from '../../lib.js';

/**
 * Last template-authored default `open` state per live `<details>` element,
 * so user toggles persist while untouched elements still follow template updates.
 * @type {WeakMap<Element, boolean>}
 */
const lastTemplateDefaultOpen = new WeakMap();

/** @param {Node | null | undefined} node */
function getExplicitNodeId(node) {
    if (!node || node.nodeType !== 1) return undefined;
    const element = /** @type {Element} */ (node);
    const attrId = element.getAttribute?.('id');
    if (attrId) return attrId;
    return typeof element.id === 'string' && element.id ? element.id : undefined;
}

/** @param {Element} detailsEl */
function getDirectSummaryText(detailsEl) {
    for (let child = detailsEl.firstElementChild; child; child = child.nextElementSibling) {
        if (child.nodeName === 'SUMMARY') {
            return (child.textContent ?? '').replace(/\s+/g, ' ').trim();
        }
    }
    return '';
}

/**
 * Keys `<details>` elements whose `(summaryText, occurrenceIndex)` signature
 * exists in both trees. One-sided summaries (e.g. still streaming) stay unkeyed
 * so morphdom reuses them positionally instead of replacing the live node.
 * @param {Element} fromRoot
 * @param {Element} toRoot
 * @returns {WeakMap<Node, string> | null}
 */
function buildDetailsNodeKeys(fromRoot, toRoot) {
    const fromDetails = fromRoot.getElementsByTagName('details');
    const toDetails = toRoot.getElementsByTagName('details');
    if (fromDetails.length === 0 || toDetails.length === 0) return null;

    /** @type {Map<string, Element>} */
    const fromBySig = new Map();
    /** @type {Map<string, number>} */
    const fromCounts = new Map();
    for (let i = 0; i < fromDetails.length; i++) {
        const el = fromDetails[i];
        if (getExplicitNodeId(el)) continue;
        const summary = getDirectSummaryText(el);
        if (!summary) continue;
        const count = fromCounts.get(summary) ?? 0;
        fromCounts.set(summary, count + 1);
        fromBySig.set(`${count}:${summary}`, el);
    }
    if (fromBySig.size === 0) return null;

    /** @type {WeakMap<Node, string>} */
    const nodeKeys = new WeakMap();
    /** @type {Map<string, number>} */
    const toCounts = new Map();
    let matched = 0;
    for (let i = 0; i < toDetails.length; i++) {
        const el = toDetails[i];
        if (getExplicitNodeId(el)) continue;
        const summary = getDirectSummaryText(el);
        if (!summary) continue;
        const count = toCounts.get(summary) ?? 0;
        toCounts.set(summary, count + 1);
        const sig = `${count}:${summary}`;
        const matchingFrom = fromBySig.get(sig);
        if (matchingFrom) {
            const key = `\0details:${sig}`;
            nodeKeys.set(matchingFrom, key);
            nodeKeys.set(el, key);
            matched += 1;
        }
    }
    return matched > 0 ? nodeKeys : null;
}

/**
 * @param {Element} fromEl
 * @param {Element} toEl
 */
function isSameLogicalDetails(fromEl, toEl) {
    const fromId = getExplicitNodeId(fromEl);
    const toId = getExplicitNodeId(toEl);
    if (fromId || toId) return fromId === toId;

    const fromSummary = getDirectSummaryText(fromEl);
    if (!fromSummary) return true;
    const toSummary = getDirectSummaryText(toEl);
    return fromSummary === toSummary || toSummary.startsWith(fromSummary);
}

/**
 * Captures the effective media resource signature for `<video>`/`<audio>` elements.
 * Per HTML5 resource selection, a `src` attribute overrides child `<source>` elements;
 * mutating `<source>` children on a reused media node does not re-run resource selection
 * unless `.load()` is called after the DOM update.
 * @param {Element} mediaEl
 * @returns {string}
 */
function getMediaSourceSignature(mediaEl) {
    if (mediaEl.hasAttribute('src')) {
        return JSON.stringify({ src: mediaEl.getAttribute('src') ?? '' });
    }
    const sources = [];
    for (let child = mediaEl.firstElementChild; child; child = child.nextElementSibling) {
        if (child.nodeName === 'SOURCE') {
            sources.push([
                child.getAttribute('src') ?? '',
                child.getAttribute('type') ?? '',
                child.getAttribute('media') ?? '',
            ]);
        }
    }
    return JSON.stringify(sources);
}

/**
 * Parses HTML in an inert `<template>` document when available so unattached
 * media nodes do not start network loads before morphdom attaches them.
 * @param {HTMLElement} containerElement
 * @param {string} htmlContent
 */
function createDetachedTarget(containerElement, htmlContent) {
    const inertDoc = containerElement.ownerDocument?.createElement?.('template')?.content?.ownerDocument;
    const target = inertDoc && typeof inertDoc.createElement === 'function'
        ? inertDoc.createElement(containerElement.tagName || 'div')
        : /** @type {HTMLElement} */ (containerElement.cloneNode(false));
    target.innerHTML = htmlContent;
    return target;
}

/**
 * Records each `<details>` element's current `open` attribute inside a freshly
 * rendered container as its template-authored default, so subsequent morphs can
 * distinguish template updates from user toggles.
 * @param {Element | null | undefined} containerElement
 */
export function seedDetailsDefaultOpen(containerElement) {
    if (!containerElement || typeof containerElement.getElementsByTagName !== 'function') return;
    if (containerElement.nodeName === 'DETAILS') {
        lastTemplateDefaultOpen.set(containerElement, containerElement.hasAttribute('open'));
    }
    const detailsList = containerElement.getElementsByTagName('details');
    for (let i = 0; i < detailsList.length; i++) {
        const detailsEl = detailsList[i];
        lastTemplateDefaultOpen.set(detailsEl, detailsEl.hasAttribute('open'));
    }
}

/**
 * Incrementally morphs rendered message HTML into `containerElement` while
 * reusing live DOM nodes and preserving user-toggled `<details>` state.
 * @param {HTMLElement | null | undefined} containerElement
 * @param {string} htmlContent
 * @param {object} [options]
 * @param {(targetElement: HTMLElement) => void} [options.prepareTarget]
 */
export function morphMessageHtml(containerElement, htmlContent, { prepareTarget } = {}) {
    if (!containerElement) return;

    const html = String(htmlContent ?? '');
    if (typeof containerElement.getElementsByTagName !== 'function' || typeof containerElement.cloneNode !== 'function') {
        containerElement.innerHTML = html;
        return;
    }

    const targetElement = createDetachedTarget(containerElement, html);
    if (typeof prepareTarget === 'function') {
        prepareTarget(targetElement);
    }

    const detailsKeys = buildDetailsNodeKeys(containerElement, targetElement);
    /** @type {Set<HTMLMediaElement>} */
    const mediaToReload = new Set();
    morphdom(containerElement, targetElement, {
        childrenOnly: true,
        getNodeKey(node) {
            return getExplicitNodeId(node) ?? detailsKeys?.get(node);
        },
        onBeforeElUpdated(fromEl, toEl) {
            if (fromEl.nodeName === 'DETAILS' && toEl.nodeName === 'DETAILS') {
                const nextDefaultOpen = toEl.hasAttribute('open');
                const currentOpen = Boolean(/** @type {HTMLDetailsElement} */ (fromEl).open);
                if (isSameLogicalDetails(fromEl, toEl)) {
                    const prevDefaultOpen = lastTemplateDefaultOpen.get(fromEl);
                    const shouldPreserve = prevDefaultOpen === undefined
                        ? currentOpen !== nextDefaultOpen
                        : currentOpen !== prevDefaultOpen;
                    if (shouldPreserve) {
                        if (currentOpen) {
                            toEl.setAttribute('open', '');
                        } else {
                            toEl.removeAttribute('open');
                        }
                    }
                }
                lastTemplateDefaultOpen.set(fromEl, nextDefaultOpen);
            } else if ((fromEl.nodeName === 'VIDEO' || fromEl.nodeName === 'AUDIO') && fromEl.nodeName === toEl.nodeName) {
                if (getMediaSourceSignature(fromEl) !== getMediaSourceSignature(toEl)) {
                    mediaToReload.add(/** @type {HTMLMediaElement} */ (fromEl));
                }
            }
            return true;
        },
        onNodeAdded(node) {
            if (node.nodeType === 1) {
                seedDetailsDefaultOpen(/** @type {Element} */ (node));
            }
        },
    });

    for (const mediaEl of mediaToReload) {
        if (containerElement.contains(mediaEl) && typeof mediaEl.load === 'function') {
            mediaEl.load();
        }
    }
}
