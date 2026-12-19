/** The window of the extension library. */
import { saveSettings } from '../../script.js';
import {
    confirmExtensionDeletion, disableExtension, enableExtension, getExtensionStates, installExtension, isOfficialExtension, openThirdPartyExtensionMenu,
} from '../extensions.js';
import { t, translate } from '../i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { SlashCommandParser } from '../slash-commands/SlashCommandParser.js';
import { isAdmin } from '../user.js';
import { accountStorage } from '../util/AccountStorage.js';
import { flashHighlight, toggleDrawer } from '../utils.js';
import { getListName, joinTags, readListing } from './catalog.js';
import { createChips, createMarker, sortTags } from './chips.js';
import { createCover, createTile } from './covers.js';
import { button, canAnimate, formatAge, formatNumber, h, icon, isNarrow } from './dom.js';
import { buildInventory, findItems, getPossibleOrders, isInScope } from './inventory.js';
import { createPage, isPending } from './page.js';
import { downloadList, downloadPictures, getLibrarySettings, getListUrl, getStoredCopy, shouldRefresh, updateLibrarySettings } from './source.js';
import { DEFAULT_TAGS } from './tags.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */
/** @typedef {import('./inventory.js').Scope} Scope */
/** @typedef {import('./inventory.js').Order} Order */

const VIEW_KEY = 'ExtensionLibrary_View';
const ORDER_KEY = 'ExtensionLibrary_Order';

/** Where the built-in extensions have their settings. */
const SETTINGS = {
    assets: '#assets_container', caption: '#caption_container', 'connection-manager': '#connection_profiles', expressions: '#expressions_container', memory: '#summarize_container',
    'quick-reply': '#qr_container', regex: '#regex_container', 'stable-diffusion': '#sd_container', translate: '#translation_container', tts: '#tts_container', vectors: '#vectors_container',
};

const state = {
    /** @type {import('./source.js').ListCopy|null} */
    copy: null,
    loading: false,
    /** Why the last download failed, or an empty string */
    error: '',
    /** @type {LibraryItem[]} */
    items: [],
    /** @type {Record<string, import('./catalog.js').LibraryTag>} */
    tags: joinTags(DEFAULT_TAGS),
    /** @type {Record<string, import('./catalog.js').Listing>} Listings of the extensions on this server, by internal name */
    listings: {},
    view: 'gallery',
    /** @type {Order} */
    order: 'stars',
    /** @type {Scope} */
    scope: 'all',
    /** @type {Set<string>} */
    chosenTags: new Set(),
    query: '',
    /** @type {Set<string>} */
    saved: new Set(),
    /** @type {'start'|'list'|'item'} What the panel shows */
    pane: 'start',
    /** @type {string|null} Id of the extension in the panel */
    selected: null,
    /** An address to suggest as the custom list */
    suggestedUrl: '',
};

/** @type {Popup|null} */
let popup = null;
/** Addresses of the stored pictures while the window is open. @type {Map<Blob, string>} */
const pictureUrls = new Map();
/** Elements of the window while it is open */
let root, rows, pane, count, filters, search, order, listName;

const getScopes = () => ({ all: t`All`, core: t`Built-in`, official: t`Official`, third: t`Third-party`, installed: t`Added by you`, saved: t`Saved` });
const getOrders = () => ({ stars: t`Most stars`, trend: t`Rising`, changed: t`Recently updated`, release: t`Newest release`, name: t`Name` });
const getItem = id => state.items.find(x => x.id === id);

function getSourceName() {
    const { source, url } = getLibrarySettings();
    if (source === 'none') return t`No list`;
    if (source === 'official') return t`SillyTavern’s list`;
    return state.copy?.list.name || (url ? getListName(url) : t`Another list`);
}

/* Data */

/** Reads the listings that come with the extensions on this server. */
async function loadListings() {
    const missing = getExtensionStates().filter(x => typeof x.manifest.listing === 'string' && !state.listings[x.name]);
    await Promise.all(missing.map(async ({ name, manifest }) => {
        try {
            const folder = new URL(`/scripts/extensions/${name}/`, location.origin).href;
            const url = new URL(manifest.listing, folder).href;
            // Otherwise opening the library could contact any server, even for an extension that is turned off
            if (!url.startsWith(folder)) throw new Error('It has to be in the folder of the extension');
            const response = await fetch(url);
            if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
            state.listings[name] = translateListing(readListing(await response.json(), url));
        } catch (error) {
            console.warn(`Extension library: the listing of ${name} could not be read`, error);
        }
    }));
}

/** @param {import('./catalog.js').Listing} listing */
function translateListing(listing) {
    const translateAll = texts => texts.map(x => translate(x));
    const answers = Object.entries(listing.touches?.answers ?? {}).map(([key, x]) => [key, { ...x, note: translate(x.note) }]);
    return {
        ...listing,
        name: translate(listing.name),
        description: translate(listing.description),
        about: translate(listing.about),
        steps: translateAll(listing.steps),
        notes: translateAll(listing.notes),
        images: listing.images.map(x => ({ ...x, caption: translate(x.caption) })),
        touches: listing.touches && { ...listing.touches, answers: Object.fromEntries(answers) },
    };
}

function updateItems() {
    state.tags = joinTags(DEFAULT_TAGS, state.copy?.list.tags);
    state.items = buildInventory({
        states: getExtensionStates(),
        listings: state.listings,
        entries: state.copy?.list.entries ?? [],
        signals: state.copy?.signals ?? {},
        isOfficial: isOfficialExtension,
    });
    for (const item of state.items) {
        addRegisteredCommands(item);
        item.cover = getPictureUrl(item.cover);
        item.images = item.images.map(x => ({ ...x, src: getPictureUrl(x.src) })).filter(x => x.src);
    }
}

/**
 * Pictures of a list are only shown from its copy, so showing them contacts nobody.
 * @param {string} src Address from a listing
 * @returns {string} An address on this computer, or an empty string if there is no picture yet
 */
function getPictureUrl(src) {
    if (!src || src.startsWith(`${location.origin}/`)) return src;
    const blob = state.copy?.pictures[src];
    if (!(blob instanceof Blob)) return '';
    if (!pictureUrls.has(blob)) pictureUrls.set(blob, URL.createObjectURL(blob));
    return pictureUrls.get(blob);
}

/** Commands of a loaded extension are known to SillyTavern, so nobody has to write them down. */
function addRegisteredCommands(item) {
    const { installed, commands: written } = item;
    if (!installed?.active || written.length) return;
    const isThirdParty = installed.type !== 'system';
    const folder = installed.name.replace(/^third-party\//, '');
    const commands = Object.values(SlashCommandParser.commands).filter(x => x.isExtension && x.isThirdParty === isThirdParty && x.source === folder);
    item.commands = [...new Set(commands.map(x => `/${x.name}`))].sort();
}

/** Gets a new copy of the list. Only runs after a click, or if somebody turned on the daily copy. */
async function refreshList() {
    const url = getListUrl();
    if (state.loading || !url) return;
    Object.assign(state, { loading: true, error: '' });
    draw();
    let copy = null;
    let error = '';
    try {
        copy = await downloadList();
    } catch (reason) {
        console.error('Extension library: the list could not be downloaded', reason);
        error = String(reason.message || reason);
    }
    state.loading = false;
    // Somebody may have chosen another list in the meantime
    if (url === getListUrl()) {
        state.error = error;
        state.copy = copy ?? state.copy;
        updateItems();
        if (state.pane === 'list' && copy) state.pane = 'start';
    }
    draw();
    if (copy) await loadPictures(copy);
}

/** Gets the pictures of a list, if they are wanted. Only runs after a click, or together with the daily copy. */
async function loadPictures(copy) {
    if (!copy || !getLibrarySettings().pictures) return;
    const pictures = await downloadPictures(copy);
    if (!popup || state.copy !== copy) return;
    copy.pictures = pictures;
    updateItems();
    draw();
    if (state.pane === 'item') showPane('item', state.selected);
}

/** @param {Partial<import('./source.js').LibrarySettings>} changes */
async function changeSource(changes) {
    updateLibrarySettings(changes);
    const url = getListUrl();
    const copy = await getStoredCopy();
    // Somebody may have chosen another list in the meantime
    if (!popup || url !== getListUrl()) return;
    Object.assign(state, { copy, error: '', scope: 'all' });
    state.chosenTags.clear();
    updateItems();
    state.pane = 'list';
    draw();
    pane.querySelector('input[type=radio]:checked')?.focus();
}

/* List and gallery */

/** The chosen order, or the name while there are no numbers for it. @returns {Order} */
const getActiveOrder = () => getPossibleOrders(state.items).includes(state.order) ? state.order : 'name';

/** @param {LibraryItem} item */
function createMetric(item) {
    const { installed, signals } = item;
    if (installed?.error) return h('span', { class: 'extlib-state extlib-warn' }, t`Not loaded`);
    if (installed && !installed.enabled) return h('span', { class: 'extlib-state' }, t`Turned off`);
    if (item.origin === 'core') return null;
    if (installed) return h('span', { class: 'extlib-state' }, icon('fa-check'), ' ', t`Added`);
    if (signals.stars === undefined) return null;
    const second = {
        trend: () => signals.trend > 0 ? t`+${formatNumber(signals.trend)} in 30 days` : '',
        changed: () => signals.changed ? formatAge(signals.changed) : '',
        release: () => signals.release ? formatAge(signals.release.date) : '',
    }[getActiveOrder()]?.();
    return [h('span', { class: 'extlib-stars' }, icon('fa-star', t`Stars`), ` ${formatNumber(signals.stars)}`), second ? h('small', {}, second) : null];
}

const createItemButton = (item, name, ...children) => h('button', {
    type: 'button', class: `extlib-item ${name}`, 'data-id': item.id, 'aria-current': state.selected === item.id ? 'true' : null, onclick: () => showPane('item', item.id),
}, children);

const createRow = (item, rank) => createItemButton(item, 'extlib-row',
    h('span', { class: 'extlib-rank' }, rank),
    createTile(item, state.tags),
    h('span', { class: 'extlib-what' },
        h('span', { class: 'extlib-name' }, h('strong', {}, item.name), createMarker(item)),
        h('span', { class: 'extlib-text' }, item.description),
        createChips(sortTags(item.tags, state.tags), state.tags, { letters: isNarrow() ? 33 : 52 })),
    h('span', { class: 'extlib-metric' }, createMetric(item)));

const createCard = item => createItemButton(item, 'extlib-card',
    h('span', { class: 'extlib-name' }, h('strong', {}, item.name), createMarker(item)),
    h('span', { class: 'extlib-picture' }, createCover(item, state.tags, getLibrarySettings().pictures), h('span', { class: 'extlib-badge' }, createMetric(item))),
    h('span', { class: 'extlib-text' }, item.description),
    createChips(sortTags(item.tags, state.tags), state.tags, { letters: 35 }));

/** Runs a change, and lets everything on screen glide from its old place to its new one. */
function glide(change) {
    const getPlaces = () => new Map([...rows.querySelectorAll('[data-row]')].map(x => [x.dataset.row, x.getBoundingClientRect()]));
    const before = getPlaces();
    change();
    if (!canAnimate(rows)) return;
    const frame = rows.getBoundingClientRect();
    const after = getPlaces();
    for (const element of rows.querySelectorAll('[data-row]')) {
        const [old, now] = [before.get(element.dataset.row), after.get(element.dataset.row)];
        if (now.bottom < frame.top || now.top > frame.bottom) continue;
        if (!old || old.bottom < frame.top - 200 || old.top > frame.bottom + 200) {
            // Coming from far outside would only be a blur, so it fades in where it belongs
            element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
        } else if (old.top !== now.top || old.left !== now.left) {
            element.animate([{ transform: `translate(${old.left - now.left}px, ${old.top - now.top}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
        }
    }
}

const drawRowsAnimated = () => glide(() => {
    drawRows();
    rows.scrollTop = 0;
});

function drawRows() {
    const groups = findItems(state.items, { ...state, order: getActiveOrder() }, state.tags);
    const titles = { unranked: getActiveOrder() === 'release' ? t`No release published` : t`No numbers yet`, core: t`Comes with SillyTavern` };
    const total = groups.reduce((sum, x) => sum + x.items.length, 0);
    const isGallery = state.view === 'gallery';
    const createGroup = ({ kind, items }) => [
        titles[kind] && groups.length > 1 ? h('h4', {}, titles[kind], h('span', {}, ` ${items.length}`)) : null,
        h(kind === 'ranked' ? 'ol' : 'ul', { class: isGallery ? 'extlib-cards' : null },
            items.map((x, i) => h('li', { 'data-row': x.id }, isGallery ? createCard(x) : createRow(x, kind === 'ranked' ? i + 1 : '')))),
    ];
    // The list view has a panel for this. The gallery and a phone do not
    const offer = !state.query && state.scope === 'all' ? createOffer() : null;
    offer?.classList.add('extlib-narrow');
    rows.replaceChildren(...[offer, ...total ? groups.flatMap(createGroup) : [createEmpty()]].filter(Boolean));
    count.textContent = total === 1 ? t`1 extension` : t`${total} extensions`;
}

function createEmpty() {
    if (state.scope === 'saved' && !state.query) return h('p', { class: 'extlib-empty' }, t`Press Save on an extension to keep it here. Only you can see this.`);
    if (state.scope === 'installed' && !state.query) return h('p', { class: 'extlib-empty' }, t`You have not added an extension yet.`);
    const isMissing = !state.copy && Boolean(getListUrl());
    const clear = () => {
        clearFilters();
        draw();
    };
    return h('div', { class: 'extlib-empty' },
        h('p', {}, isMissing ? t`None of the extensions you have match. The downloadable ones are not here yet.` : t`Nothing matches.`),
        isMissing ? button(t`Get the list`, refreshList, { class: 'extlib-primary' }) : button(t`Clear search and filters`, clear));
}

function clearFilters() {
    Object.assign(state, { query: '', scope: 'all' });
    state.chosenTags.clear();
}

/** Arrow keys move through the list, and through the gallery in both directions. */
function onRowsKeyDown(event) {
    const isGallery = state.view === 'gallery';
    if (!['ArrowDown', 'ArrowUp', ...isGallery ? ['ArrowLeft', 'ArrowRight'] : []].includes(event.key)) return;
    const all = [...rows.querySelectorAll('.extlib-item')];
    const index = all.indexOf(document.activeElement);
    if (index < 0) return;
    const isDown = event.key === 'ArrowDown';
    let next = all[index + (isDown || event.key === 'ArrowRight' ? 1 : -1)];
    if (isGallery && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        const { left, top } = all[index].getBoundingClientRect();
        const others = all.map(element => ({ element, place: element.getBoundingClientRect() })).filter(({ place }) => isDown ? place.top > top + 8 : place.top < top - 8);
        const tops = others.map(x => x.place.top);
        const line = isDown ? Math.min(...tops) : Math.max(...tops);
        next = others.filter(x => Math.abs(x.place.top - line) < 8).sort((a, b) => Math.abs(a.place.left - left) - Math.abs(b.place.left - left))[0]?.element;
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
}

/* Panel */

function closePane() {
    const last = state.selected;
    showPane('start');
    if (last) rows.querySelector(`[data-id="${CSS.escape(last)}"]`)?.focus();
}

/**
 * @param {'start'|'list'|'item'} name
 * @param {string|null} [id] Which extension to show
 */
function showPane(name, id = null) {
    const item = name === 'item' ? getItem(id) : null;
    // It may be gone, for example after changing the list
    if (name === 'item' && !item) name = 'start';
    // A new extension may have registered its commands only after it was installed
    if (item) addRegisteredCommands(item);
    const isChanging = root.classList.contains('extlib-open') !== (name !== 'start');
    Object.assign(state, { pane: name, selected: item?.id ?? null });
    for (const element of rows.querySelectorAll('.extlib-item')) {
        if (element.dataset.id === state.selected) element.setAttribute('aria-current', 'true');
        else element.removeAttribute('aria-current');
    }
    const back = button([icon('fa-arrow-left'), t`Back`], closePane, { class: 'extlib-back' });
    const content = name === 'start' ? createStart() : [back, ...name === 'list' ? createListSettings() : createPage(item, createPageActions())];
    pane.replaceChildren(...content.filter(Boolean));
    const arrange = () => {
        root.classList.toggle('extlib-open', name !== 'start');
        pane.scrollTop = 0;
        if (state.selected) rows.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    };
    // In the gallery the panel takes room from the cards, so they move over
    if (isChanging && state.view === 'gallery') glide(arrange);
    else arrange();
    // The button that was pressed may be gone now. Without focus, the keyboard would no longer reach the window
    if (popup && document.activeElement === document.body) pane.focus({ preventScroll: true });
    if (!canAnimate(pane)) return;
    for (const element of pane.children) element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140 });
}

const createError = () => state.error ? h('p', { class: 'extlib-warn', role: 'alert' }, t`The list could not be downloaded: ${state.error}`) : null;
const createRefreshButton = () => button(state.loading ? t`Getting the list` : state.copy ? t`Refresh now` : t`Get the list`, refreshList, { class: 'extlib-primary', disabled: state.loading });

/** Invites to download the list, and says what that means. */
function createOffer() {
    const url = getListUrl();
    if (state.copy || !url) return null;
    return h('section', { class: 'extlib-offer' },
        h('h3', {}, t`There are more extensions in ${getSourceName()}`),
        createError(),
        h('p', {}, t`These ${state.items.length} are already here. To see the others, SillyTavern gets the list, its pictures and its star counts from the address below. It sends nothing about your chats or what you have installed. The site that hosts the list sees normal downloads.`),
        h('p', { class: 'extlib-url' }, url),
        h('div', { class: 'extlib-actions' }, createRefreshButton(), button(t`Use another list`, () => showPane('list'))));
}

function createStart() {
    const createPurpose = ([key, tag]) => {
        const found = state.items.filter(x => x.tags.includes(key)).sort((a, b) => (b.signals.stars ?? 0) - (a.signals.stars ?? 0));
        return found.length ? h('li', {}, h('button', { type: 'button', onclick: () => filterTag(key) },
            h('strong', {}, translate(tag.description || tag.name)),
            h('span', { class: 'extlib-number' }, String(found.length)),
            h('span', { class: 'extlib-names' }, found.slice(0, 3).map(x => x.name).join(', ')))) : null;
    };
    const purposes = Object.entries(state.tags).filter(([, tag]) => tag.group === 'purpose').map(createPurpose);
    return [createOffer(), h('h3', {}, t`What do you want to do?`), h('ul', { class: 'extlib-purposes' }, purposes)];
}

function createListSettings() {
    const { source, url, daily, pictures } = getLibrarySettings();
    const useAddress = () => {
        const value = address.value.trim();
        if (!URL.canParse(value) || !/^https?:/i.test(value)) {
            // The old list stays until there is an address
            pane.querySelector(`input[value=${source}]`).checked = true;
            address.focus();
            toastr.info(t`Enter the web address of the list first.`);
            return;
        }
        state.suggestedUrl = '';
        changeSource({ source: 'custom', url: new URL(value).href });
    };
    const address = h('input', { class: 'text_pole', type: 'url', 'aria-label': t`Address of the list`, placeholder: 'https://', value: state.suggestedUrl || url, onchange: useAddress });
    const useSuggestion = state.suggestedUrl ? button(t`Use this list`, useAddress) : null;

    const createChoice = (value, title, note, onchange, extra) => h('div', { class: 'extlib-choice' },
        h('label', { class: 'checkbox_label' }, h('input', { type: 'radio', name: 'extlib-source', value, checked: source === value, onchange }), h('strong', {}, title)),
        h('p', {}, note), extra);
    const createToggle = (key, checked, label) => {
        const onchange = event => {
            updateLibrarySettings({ [key]: event.target.checked });
            drawRows();
            if (key === 'pictures' && state.copy && !Object.keys(state.copy.pictures).length) loadPictures(state.copy);
        };
        return h('label', { class: 'checkbox_label' }, h('input', { type: 'checkbox', checked, disabled: source === 'none', onchange }), h('span', {}, label));
    };

    return [
        h('h3', {}, t`Where downloadable extensions come from`),
        h('p', {}, t`A list is one file that somebody publishes. You can use any list, or none. Extensions you already have stay installed when you change it.`),
        createChoice('official', t`SillyTavern’s list`, t`Kept by the SillyTavern team.`, () => changeSource({ source: 'official' })),
        createChoice('custom', t`Another list`, t`SillyTavern’s list is then not contacted at all.`, useAddress, [address, useSuggestion]),
        createChoice('none', t`No list`, t`Only the extensions that are already here.`, () => changeSource({ source: 'none' })),
        h('div', {},
            createToggle('daily', daily, t`Get a new copy when I open the library, at most once a day`),
            createToggle('pictures', pictures, t`Show pictures from the list`)),
        createError(),
        h('div', { class: 'extlib-actions' }, source === 'none' ? null : createRefreshButton(), button(t`Install from an address`, installFromAddress)),
    ];
}

/* What an extension page can do */

/** Shows the new state after something changed on this server. */
async function onExtensionsChanged() {
    await loadListings();
    updateItems();
    if (!popup) return;
    draw();
    if (state.pane === 'item') showPane('item', state.selected);
}

async function installFromAddress() {
    await openThirdPartyExtensionMenu();
    await onExtensionsChanged();
}

/** @returns {import('./page.js').PageActions} */
function createPageActions() {
    return {
        tags: state.tags,
        pictures: getLibrarySettings().pictures,
        canInstallForAll: isAdmin(),
        isSaved: item => state.saved.has(item.id),
        toggleSaved(item) {
            if (!state.saved.delete(item.id)) state.saved.add(item.id);
            updateLibrarySettings({ saved: [...state.saved] });
            drawScopes();
            if (state.scope === 'saved') drawRows();
            return state.saved.has(item.id);
        },
        filterTag,
        getSettingsOpener(item) {
            const selector = item.origin === 'core' ? SETTINGS[item.installed.name] : '';
            return selector && document.querySelector(selector) ? () => openSettings(selector) : null;
        },
        async install(item, forAll) {
            try {
                // The warning is next to the button
                await installExtension(item.url, forAll, '', { riskAcknowledged: true });
            } catch (error) {
                console.error(`Extension library: ${item.url} could not be installed`, error);
                toastr.error(t`The extension could not be installed. See the browser console for details.`);
            }
            await onExtensionsChanged();
        },
        async setEnabled(item, enabled) {
            await (enabled ? enableExtension : disableExtension)(item.installed.name, false);
            await onExtensionsChanged();
        },
        async remove(item) {
            await confirmExtensionDeletion(item.installed.name.replace(/^third-party/, ''));
        },
        async manage() {
            await popup.complete(POPUP_RESULT.CANCELLED);
            $('#extensions_details').trigger('click');
        },
        async reload() {
            await saveSettings();
            location.reload();
        },
    };
}

/** Closes the library and shows the settings of a built-in extension. */
async function openSettings(selector) {
    await popup.complete(POPUP_RESULT.CANCELLED);
    const panel = $(selector).closest('.drawer');
    if (panel.children('.drawer-content').hasClass('closedDrawer')) panel.children('.drawer-toggle').trigger('click');
    // Containers of extensions have no box of their own, so this is about the section inside
    const section = $(selector).find('.inline-drawer').first();
    if (section.length) toggleDrawer(section[0], true);
    const settings = section.length ? section : $(selector);
    // The panel needs a moment to open
    setTimeout(() => {
        settings[0].scrollIntoView({ block: 'start', behavior: 'smooth' });
        flashHighlight(settings);
    }, 300);
}

/** Shows only what has this tag. */
function filterTag(key) {
    clearFilters();
    state.chosenTags.add(key);
    if (isNarrow()) showPane('start');
    draw({ animated: true });
}

/* The rest of the window */

function setView(name) {
    if (state.view === name) return;
    state.view = name;
    accountStorage.setItem(VIEW_KEY, name);
    drawView();
    drawRows();
    rows.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
    if (!canAnimate(rows)) return;
    for (const element of rows.children) element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
}

function drawView() {
    root.classList.toggle('extlib-gallery', state.view === 'gallery');
    for (const element of root.querySelectorAll('[data-view]')) element.setAttribute('aria-pressed', String(element.dataset.view === state.view));
}

function drawFilters() {
    const focused = filters.contains(document.activeElement) ? document.activeElement.id : '';
    const used = Object.keys(state.tags).filter(key => state.chosenTags.has(key) || state.items.some(x => x.tags.includes(key)));
    const onToggle = key => {
        if (!state.chosenTags.delete(key)) state.chosenTags.add(key);
        drawFilters();
        drawRowsAnimated();
    };
    const createGroup = (label, name) => {
        const keys = used.filter(x => state.tags[x].group === name);
        return keys.length ? h('div', { role: 'group', 'aria-label': label }, h('small', {}, label), createChips(keys, state.tags, { onToggle, chosen: state.chosenTags })) : null;
    };
    filters.replaceChildren(...[createGroup(t`Purpose`, 'purpose'), createGroup(t`Adds or uses`, 'uses')].filter(Boolean));
    if (focused) document.getElementById(focused)?.focus();
}

function drawScopes() {
    for (const element of root.querySelectorAll('[data-scope]')) {
        const scope = element.dataset.scope;
        const size = state.items.filter(x => isInScope(x, scope, state.saved)).length;
        element.setAttribute('aria-pressed', String(state.scope === scope));
        element.lastChild.textContent = ` ${size}`;
        element.hidden = !size && ['official', 'third'].includes(scope);
    }
}

function getListNote() {
    if (!getListUrl()) return '';
    if (state.loading) return t`getting a new copy`;
    if (state.error) return state.copy ? t`could not refresh, this copy is from ${formatAge(state.copy.time)}` : t`could not be downloaded`;
    return state.copy ? t`copy from ${formatAge(state.copy.time)}` : t`not downloaded`;
}

function draw({ animated = false } = {}) {
    if (!popup) return;
    const scroll = rows.scrollTop;
    search.value = state.query;
    order.replaceChildren(...getPossibleOrders(state.items).map(x => h('option', { value: x, selected: x === getActiveOrder() }, getOrders()[x])));
    order.disabled = Boolean(state.query);
    listName.replaceChildren(h('span', {}, getSourceName(), ' ', h('small', { class: state.error ? 'extlib-warn' : null }, getListNote())), button(t`Change`, () => showPane('list')));
    drawView();
    drawFilters();
    drawScopes();
    if (animated) {
        drawRowsAnimated();
    } else {
        drawRows();
        rows.scrollTop = scroll;
    }
    if (state.pane !== 'item') showPane(state.pane);
}

function createWindow() {
    const onSearch = () => {
        state.query = search.value;
        order.disabled = Boolean(state.query);
        drawRows();
        rows.scrollTop = 0;
    };
    const onOrder = () => {
        state.order = order.value;
        accountStorage.setItem(ORDER_KEY, state.order);
        drawRowsAnimated();
    };
    const onScope = scope => {
        state.scope = scope;
        drawScopes();
        drawRowsAnimated();
    };
    const createViewButton = (name, symbol, label) => h('button', { type: 'button', 'data-view': name, title: label, 'aria-label': label, onclick: () => setView(name) }, icon(symbol));

    search = h('input', { class: 'text_pole', type: 'search', placeholder: t`Search by name, purpose or /command`, 'aria-label': t`Search extensions`, oninput: onSearch });
    order = h('select', { class: 'text_pole', 'aria-label': t`Order`, onchange: onOrder });
    count = h('span', { class: 'extlib-count', role: 'status' });
    filters = h('div', { class: 'extlib-filters' });
    listName = h('div', { class: 'extlib-list' });
    rows = h('div', { class: 'extlib-rows', onkeydown: onRowsKeyDown });
    pane = h('div', { class: 'extlib-pane', tabindex: '-1' });
    root = h('div', { class: 'extlib' },
        h('div', { class: 'extlib-top' }, h('h2', {}, t`Extension library`), listName),
        h('div', { class: 'extlib-tools' },
            h('div', { class: 'extlib-find' }, search, order,
                h('div', { class: 'extlib-views', role: 'group', 'aria-label': t`View` }, createViewButton('gallery', 'fa-grip', t`Gallery`), createViewButton('list', 'fa-list', t`List`))),
            h('div', { class: 'extlib-scopebar' },
                h('div', { class: 'extlib-scopes', role: 'group', 'aria-label': t`Show` },
                    Object.entries(getScopes()).map(([scope, label]) => h('button', { type: 'button', 'data-scope': scope, onclick: () => onScope(scope) }, label, h('span', {})))),
                count),
            filters),
        h('div', { class: 'extlib-body' }, rows, pane));
}

/**
 * Opens the extension library.
 * @param {object} [options]
 * @param {string} [options.listUrl] A list the user has loaded elsewhere. The library suggests it, but does not contact it
 * @returns {Promise<void>} Resolves when the library is closed
 */
export async function openExtensionLibrary({ listUrl = '' } = {}) {
    if (popup) return;
    createWindow();
    clearFilters();
    Object.assign(state, {
        pane: listUrl && listUrl !== getListUrl() ? 'list' : 'start',
        suggestedUrl: listUrl,
        selected: null,
        error: '',
        saved: new Set(getLibrarySettings().saved),
        view: accountStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'gallery',
        order: accountStorage.getItem(ORDER_KEY) ?? 'stars',
    });
    // On a phone, focusing the field would open the keyboard
    popup = new Popup(root, POPUP_TYPE.DISPLAY, '', { wide: true, large: true, leftAlign: true, onOpen: () => { if (!isNarrow()) search.focus(); } });
    // The popup is made from a template and belongs to its inactive document until it is shown. Firefox refuses stored pictures there
    document.adoptNode(popup.dlg);
    popup.dlg.classList.add('extlib-popup');
    // Escape first closes what is open on top of the gallery, then the library
    popup.dlg.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || state.pane === 'start') return;
        event.preventDefault();
        event.stopPropagation();
        closePane();
    }, true);

    try {
        [state.copy] = await Promise.all([getStoredCopy(), loadListings()]);
        updateItems();
        draw();
        if (await shouldRefresh(state.copy)) refreshList();
        await popup.show();
    } finally {
        popup = null;
        pictureUrls.forEach(url => URL.revokeObjectURL(url));
        pictureUrls.clear();
    }
    if (getExtensionStates().some(isPending)) {
        toastr.info(t`Click here to reload SillyTavern now.`, t`Some extensions change with the next reload`, { timeOut: 10_000, onclick: () => location.reload() });
    }
}
