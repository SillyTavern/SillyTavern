/** The window of the extension library. */
import { saveSettings } from '../../script.js';
import {
    confirmExtensionDeletion, disableExtension, enableExtension, getExtensionFolder, getExtensionStates, installExtension, isOfficialExtension, openThirdPartyExtensionMenu,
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
import { button, canAnimate, createSwitch, fadeIn, formatAge, formatNumber, h, icon, isNarrow, isOwnFile } from './dom.js';
import { buildInventory, findItems, getPossibleOrders, isInScope } from './inventory.js';
import { createInstallation, disableAll, enableAll, getRestorable } from './manage.js';
import { createPage, isPending } from './page.js';
import { downloadList, downloadPictures, getLibrarySettings, getListUrl, getStoredCopy, shouldRefresh, updateLibrarySettings } from './source.js';
import { DEFAULT_TAGS } from './tags.js';
import { canManage, checkForUpdates, getAutoUpdateMode, getUpdateInfo, getUpdateProgress, hasUpdate, installUpdates, isReloadNeeded, setAutoUpdateMode, wasChecked } from './updates.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */
/** @typedef {import('./inventory.js').Scope} Scope */
/** @typedef {import('./inventory.js').Order} Order */

/** Managing what is installed has its own view and order, so it does not change how the library looks for browsing. */
const STORAGE_KEYS = { view: 'ExtensionLibrary_View', manageView: 'ExtensionLibrary_ManageView', order: 'ExtensionLibrary_Order', manageOrder: 'ExtensionLibrary_ManageOrder' };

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
    manageView: 'list',
    /** @type {Order} */
    order: 'stars',
    /** @type {Order} */
    manageOrder: 'name',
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
let root, rows, bar, list, pane, count, filters, search, order, listName;

const getScopes = () => ({ all: t`All`, core: t`Built-in`, official: t`Official`, third: t`Third-party`, installed: t`Installed`, saved: t`Saved` });
const getOrders = () => ({ stars: t`Most stars`, trend: t`Trending`, changed: t`Recently updated`, release: t`Newest release`, name: t`A-Z`, loading: t`Loading order` });

/** Whether everything in the list is on this server, so it can be turned on and off there. */
const isManaging = () => ['installed', 'core'].includes(state.scope);
const getViewKey = () => state.scope === 'installed' ? 'manageView' : 'view';
const getOrderKey = () => isManaging() ? 'manageOrder' : 'order';
const getScopedOrders = () => getPossibleOrders(state.items, { hasLoadingOrder: isManaging() });
const getItem = id => state.items.find(x => x.id === id);

function getSourceName() {
    const { source, url } = getLibrarySettings();
    if (source === 'none') return t`No list`;
    if (source === 'official') return t`Official list`;
    return state.copy?.list.name || (url ? getListName(url) : t`Custom list`);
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
    if (!src || isOwnFile(src)) return src;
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
    const folder = getExtensionFolder(installed.name);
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
        error = translate(String(reason.message || reason));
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
const getActiveOrder = () => getScopedOrders().includes(state[getOrderKey()]) ? state[getOrderKey()] : 'name';

/** @param {LibraryItem} item */
function createMetric(item) {
    const { installed, signals } = item;
    if (installed?.error) return h('span', { class: 'extlib-state extlib-warn' }, t`Not loaded`);
    if (installed && !installed.enabled) return h('span', { class: 'extlib-state' }, t`Disabled`);
    if (item.origin === 'core') return null;
    if (installed && state.scope === 'installed') return h('span', { class: 'extlib-state' }, installed.manifest.version);
    if (hasUpdate(item)) return h('span', { class: 'extlib-state' }, icon('fa-circle-arrow-up'), ' ', t`Update available`);
    if (installed) return h('span', { class: 'extlib-state' }, icon('fa-check'), ' ', t`Installed`);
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
    rank === null ? null : h('span', { class: 'extlib-rank' }, rank),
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
            fadeIn(element);
        } else if (old.top !== now.top || old.left !== now.left) {
            element.animate([{ transform: `translate(${old.left - now.left}px, ${old.top - now.top}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
        }
    }
}

/** An installed extension in the list, with what matters for managing it. @param {LibraryItem} item */
function createInstalledRow(item) {
    const { installed, origin, owner } = item;
    const status = isPending(installed) ? t`Reload required` : installed.enabled ? '' : t`Disabled`;
    const facts = [origin === 'core' ? '' : installed.manifest.version, origin === 'core' ? '' : owner, status].filter(Boolean);
    return createItemButton(item, 'extlib-row',
        createTile(item, state.tags),
        h('span', { class: 'extlib-what' },
            h('span', { class: 'extlib-name' }, h('strong', {}, item.name), createMarker(item)),
            h('span', { class: installed.error ? 'extlib-warn' : 'extlib-text' }, installed.error || item.description),
            facts.length ? h('small', {}, facts.join(' · ')) : null));
}

/** What can be done with an installed extension without opening its page. @param {LibraryItem} item */
function createControls(item) {
    const { installed } = item;
    const status = getUpdateInfo(item)?.status;
    const control = status === 'updated' ? h('span', { class: 'extlib-state' }, icon('fa-check'), ' ', t`Updated`)
        : createUpdateButton(item) ?? (status === 'failed' ? h('span', { class: 'extlib-state' }, t`Could not check`) : null);
    const toggle = createSwitch(installed.enabled, item.name, enabled => changeEnabled(item, enabled), { 'data-control': 'switch', title: installed.enabled ? t`Disable` : t`Enable` });
    return h('div', { class: 'extlib-controls' }, state.scope === 'installed' ? control : null, toggle);
}

/** Changes run one after the other, because each one saves the settings. */
let lastChange = Promise.resolve();

/** @param {() => Promise<void>} change */
function changeInstalled(change) {
    lastChange = lastChange.then(change).catch(error => {
        console.error('Extension library: the extension state could not be changed', error);
        toastr.error(t`Could not change the extension. See the browser console for details.`);
    }).then(onExtensionsChanged);
    return lastChange;
}

const changeEnabled = (item, enabled) => changeInstalled(async () => {
    if (getExtensionStates().find(x => x.name === item.installed.name)?.enabled !== enabled) await (enabled ? enableExtension : disableExtension)(item.installed.name, false);
});

/** A button that keeps the focus while its work is running. Moving it away would press Enter on the next button too. */
const createBusyButton = (label, props) => button(label, null, { ...props, 'aria-disabled': 'true' });

/** @param {LibraryItem} item */
function createUpdateButton(item, props = {}) {
    if (!hasUpdate(item)) return null;
    const isUpdating = getUpdateInfo(item)?.status === 'updating';
    if (isUpdating) return createBusyButton(t`Updating...`, { 'data-control': 'update', ...props });
    return button(t`Update`, () => update([item]), { 'data-control': 'update', 'aria-label': t`Update ${item.name}`, ...props });
}

/** @param {LibraryItem[]} items */
async function update(items) {
    const updated = await installUpdates(items, drawInstalled);
    if (updated.length) toastr.success(updated.map(x => x.name).join(', '), t`Extensions updated`);
}

async function startUpdateCheck() {
    // The rows only move once, when everything is known
    await checkForUpdates(state.items, drawBar);
    drawInstalled();
}

/** Shows what changed about the installed extensions. */
function drawInstalled() {
    if (!popup) return;
    const scroll = rows.scrollTop;
    drawScopes();
    drawRows();
    rows.scrollTop = scroll;
    // Somebody may be choosing a branch there
    if (state.pane === 'item' && getItem(state.selected)?.installed && !pane.querySelector('.extlib-branches')) showPane('item', state.selected, { isRefresh: true });
}

/** The line above the installed extensions: what is known about updates, and what can be done for all of them. */
function drawBar() {
    if (!popup) return;
    const isInstalled = state.scope === 'installed';
    const needsReload = isReloadNeeded() || getExtensionStates().some(isPending);
    bar.hidden = !isInstalled && !(needsReload && isManaging());
    if (bar.hidden) return;
    const installed = isInstalled ? state.items.filter(x => x.installed && x.origin !== 'core') : [];
    const external = installed.filter(canManage);
    const progress = getUpdateProgress();
    const waiting = external.filter(x => hasUpdate(x) && getUpdateInfo(x)?.status !== 'updating');
    const updating = external.filter(x => getUpdateInfo(x)?.status === 'updating').length;
    const enabled = waiting.filter(x => x.installed.enabled);
    const failed = external.filter(x => getUpdateInfo(x)?.status === 'failed').length;
    const texts = [
        progress ? t`Checking for updates... ${progress.done} of ${progress.total}` : updating ? t`Updating...` : waiting.length === 1 ? t`1 update available` : waiting.length ? t`${waiting.length} updates available` : external.length && wasChecked() ? t`No updates available` : '',
        failed && !progress ? t`Could not check: ${failed}` : '',
        needsReload ? t`Reload required` : '',
    ];
    const [status, actions, automatic] = bar.children;
    automatic.hidden = !external.length;
    const focused = actions.contains(document.activeElement) ? document.activeElement.dataset.control : '';
    status.textContent = texts.filter(Boolean).join(' · ');
    actions.replaceChildren(...[
        needsReload ? button(t`Reload`, reload, { class: 'extlib-primary', title: t`Reload the page to apply the changes`, 'data-control': 'reload' }) : null,
        waiting.length > 1 ? button(t`Update all`, () => update(waiting), { 'data-control': 'all' }) : null,
        enabled.length > 1 && enabled.length < waiting.length ? button(t`Update enabled`, () => update(enabled), { 'data-control': 'enabled' }) : null,
        !external.length ? null : progress ? createBusyButton(t`Check for updates`, { 'data-control': 'check' }) : button(t`Check for updates`, startUpdateCheck, { 'data-control': 'check' }),
        ...createBulkButtons(installed),
        isInstalled ? button(t`Install from URL`, installFromAddress, { 'data-control': 'install' }) : null,
    ].filter(Boolean));
    if (focused) (actions.querySelector(`[data-control=${focused}]`) ?? bar).focus({ preventScroll: true });
}

function createAutoUpdateChoice() {
    const labels = { off: t`Off`, notify: t`Notify once a day`, install: t`Install once a day` };
    return h('label', { class: 'extlib-automatic' }, h('span', {}, t`Automatic updates`),
        h('select', { class: 'text_pole', onchange: event => setAutoUpdateMode(event.target.value) }, Object.entries(labels).map(([value, label]) => h('option', { value, selected: value === getAutoUpdateMode() }, label))));
}

/** @param {LibraryItem[]} installed */
function createBulkButtons(installed) {
    const restorable = getRestorable(installed);
    const hasEnabled = installed.some(x => x.installed.enabled);
    const create = (label, title, change) => button(label, event => {
        event.currentTarget.setAttribute('aria-disabled', 'true');
        return changeInstalled(change);
    }, { title, 'data-control': 'bulk' });
    return [
        restorable.length ? create(t`Restore`, t`Enable the extensions that were disabled with "Disable all"`, () => enableAll(restorable)) : null,
        hasEnabled ? create(t`Disable all`, t`Disable all third-party extensions`, () => disableAll(installed)) : null,
        installed.length && !hasEnabled && restorable.length < installed.length ? create(t`Enable all`, t`Enable all third-party extensions`, () => enableAll(installed)) : null,
    ];
}

async function reload() {
    await saveSettings();
    location.reload();
}

const drawRowsAnimated = () => glide(() => {
    drawRows();
    rows.scrollTop = 0;
});

function drawRows() {
    const focused = rows.contains(document.activeElement) ? document.activeElement : null;
    const groups = findItems(state.items, { ...state, order: getActiveOrder(), hasUpdate }, state.tags);
    const isInstalled = state.scope === 'installed';
    const titles = {
        failed: t`Not loaded`, updates: t`Updates available`, ranked: isInstalled ? t`Installed` : '', named: isInstalled ? t`Installed` : '', unranked: getActiveOrder() === 'release' ? t`No releases` : t`No data`, core: t`Built-in`,
    };
    const total = groups.reduce((sum, x) => sum + x.items.length, 0);
    const isGallery = state[getViewKey()] === 'gallery';
    // Rows without a rank only leave room for it next to rows that have one
    const hasRanks = !isInstalled && groups.some(x => x.kind === 'ranked');
    const createEntry = (item, rank) => isGallery ? createCard(item) : isInstalled ? createInstalledRow(item) : createRow(item, rank);
    const createGroup = ({ kind, items }) => [
        titles[kind] && groups.length > 1 ? h('h4', {}, titles[kind], h('span', {}, ` ${items.length}`)) : null,
        h(kind === 'ranked' ? 'ol' : 'ul', { class: isGallery ? 'extlib-cards' : null },
            items.map((x, i) => h('li', { 'data-row': x.id, class: isManaging() ? 'extlib-managed' : null }, createEntry(x, !hasRanks ? null : kind === 'ranked' ? i + 1 : ''), isManaging() ? createControls(x) : null))),
    ];
    // The list view has a panel for this. The gallery and a phone do not
    const offer = !state.query && state.scope === 'all' ? createOffer() : null;
    offer?.classList.add('extlib-narrow');
    drawBar();
    list.replaceChildren(...[offer, ...total ? groups.flatMap(createGroup) : [createEmpty()]].filter(Boolean));
    if (focused) restoreFocus(focused);
    count.textContent = total === 1 ? t`1 extension` : t`${total} extensions`;
}

/** Drawing replaces all rows, so the keyboard continues on the new element in the same place. */
function restoreFocus({ dataset, parentElement }) {
    const id = parentElement?.closest('[data-row]')?.dataset.row;
    const row = id && rows.querySelector(`[data-row="${CSS.escape(id)}"]`);
    if (!row) return;
    (dataset.control && row.querySelector(`[data-control="${dataset.control}"]`) || row.querySelector('.extlib-item')).focus({ preventScroll: true });
}

function createEmpty() {
    if (state.scope === 'saved' && !state.query) return h('p', { class: 'extlib-empty' }, t`No saved extensions.`);
    if (state.scope === 'installed' && !state.query) return h('p', { class: 'extlib-empty' }, t`No installed extensions.`);
    const isMissing = !state.copy && Boolean(getListUrl());
    const clear = () => {
        clearFilters();
        draw();
    };
    return h('div', { class: 'extlib-empty' },
        h('p', {}, isMissing ? t`No matching extensions. The extension list is not downloaded.` : t`No matching extensions.`),
        isMissing ? button(t`Download list`, refreshList, { class: 'extlib-primary' }) : button(t`Clear search and filters`, clear));
}

function clearFilters() {
    Object.assign(state, { query: '', scope: 'all' });
    state.chosenTags.clear();
}

/** Arrow keys move through the list, and through the gallery in both directions. */
function onRowsKeyDown(event) {
    const isGallery = state[getViewKey()] === 'gallery';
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
 * @param {object} [options]
 * @param {boolean} [options.isRefresh] Whether the same page is only drawn again
 */
function showPane(name, id = null, { isRefresh = false } = {}) {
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
    const content = name === 'start' ? createStart() : [back, ...name === 'list' ? createListSettings() : createPage(item, createPageActions(item))];
    const scroll = pane.scrollTop;
    pane.replaceChildren(...content.filter(Boolean));
    const arrange = () => {
        root.classList.toggle('extlib-open', name !== 'start');
        pane.scrollTop = isRefresh ? scroll : 0;
        if (state.selected && !isRefresh) rows.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    };
    // In the gallery the panel takes room from the cards, so they move over
    if (isChanging && state[getViewKey()] === 'gallery') glide(arrange);
    else arrange();
    // The button that was pressed may be gone now. Without focus, the keyboard would no longer reach the window
    if (popup && document.activeElement === document.body) pane.focus({ preventScroll: true });
    if (isRefresh || !canAnimate(pane)) return;
    for (const element of pane.children) fadeIn(element, 140);
}

const createError = () => state.error ? h('p', { class: 'extlib-warn', role: 'alert' }, t`Could not download the list: ${state.error}`) : null;
const createRefreshButton = () => button(state.loading ? t`Downloading...` : state.copy ? t`Refresh` : t`Download list`, refreshList, { class: 'extlib-primary', disabled: state.loading });

/** Invites to download the list, and says what that means. */
function createOffer() {
    const url = getListUrl();
    if (state.copy || !url) return null;
    return h('section', { class: 'extlib-offer' },
        h('h3', {}, t`Download more extensions`),
        createError(),
        h('p', {}, t`Downloads the extension list, pictures and star counts from this address. The server receives your IP address.`),
        h('p', { class: 'extlib-url' }, url),
        h('div', { class: 'extlib-actions' }, createRefreshButton(), button(t`Change list`, () => showPane('list'))));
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
    return [createOffer(), h('h3', {}, t`Browse by purpose`), h('ul', { class: 'extlib-purposes' }, purposes)];
}

function createListSettings() {
    const { source, url, daily, pictures } = getLibrarySettings();
    const useAddress = () => {
        const value = address.value.trim();
        if (!URL.canParse(value) || !/^https?:/i.test(value)) {
            // The old list stays until there is an address
            pane.querySelector(`input[value=${source}]`).checked = true;
            address.focus();
            toastr.info(t`Only valid HTTP and HTTPS URLs are allowed.`);
            return;
        }
        state.suggestedUrl = '';
        changeSource({ source: 'custom', url: new URL(value).href });
    };
    const address = h('input', { class: 'text_pole', type: 'url', 'aria-label': t`List URL`, placeholder: 'https://', value: state.suggestedUrl || url, onchange: useAddress });
    const useSuggestion = state.suggestedUrl ? button(t`Use this list`, useAddress) : null;

    const createChoice = (value, title, note, onchange, extra) => h('div', { class: 'extlib-choice' },
        h('label', { class: 'checkbox_label' }, h('input', { type: 'radio', name: 'extlib-source', value, checked: source === value, onchange }), h('strong', {}, title)),
        note ? h('p', {}, note) : null, extra);
    const createToggle = (key, checked, label) => {
        const onchange = event => {
            updateLibrarySettings({ [key]: event.target.checked });
            drawRows();
            if (key === 'pictures' && state.copy && !Object.keys(state.copy.pictures).length) loadPictures(state.copy);
        };
        return h('label', { class: 'checkbox_label' }, h('input', { type: 'checkbox', checked, disabled: source === 'none', onchange }), h('span', {}, label));
    };

    return [
        h('h3', {}, t`Extension list`),
        createChoice('official', t`Official list`, t`Maintained by the SillyTavern team.`, () => changeSource({ source: 'official' })),
        createChoice('custom', t`Custom list`, '', useAddress, [address, useSuggestion]),
        createChoice('none', t`No list`, t`Show only built-in and installed extensions.`, () => changeSource({ source: 'none' })),
        h('div', {},
            createToggle('daily', daily, t`Refresh the list once a day when the library is opened`),
            createToggle('pictures', pictures, t`Show pictures from the list`)),
        createError(),
        h('div', { class: 'extlib-actions' }, source === 'none' ? null : createRefreshButton(), button(t`Install from URL`, installFromAddress)),
    ];
}

/* What an extension page can do */

/** Shows the new state after something changed on this server. */
async function onExtensionsChanged() {
    await loadListings();
    updateItems();
    if (!popup) return;
    draw();
    if (state.pane === 'item') showPane('item', state.selected, { isRefresh: true });
}

async function installFromAddress() {
    await openThirdPartyExtensionMenu();
    await onExtensionsChanged();
}

/** @param {LibraryItem} item @returns {import('./page.js').PageActions} */
function createPageActions(item) {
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
                toastr.error(t`Could not install the extension. See the browser console for details.`);
            }
            await onExtensionsChanged();
        },
        setEnabled: changeEnabled,
        remove: canManage(item) ? async () => {
            await confirmExtensionDeletion(item.installed.name);
        } : null,
        createInstallation: () => createInstallation(item, onExtensionsChanged),
        createUpdateButton: item => createUpdateButton(item, { class: 'extlib-primary' }),
        isUpdated: item => Boolean(getUpdateInfo(item)?.changed),
        reload,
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
        settings[0].scrollIntoView({ block: 'start', behavior: canAnimate(settings[0]) ? 'smooth' : 'auto' });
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
    const key = getViewKey();
    if (state[key] === name) return;
    state[key] = name;
    accountStorage.setItem(STORAGE_KEYS[key], name);
    drawView();
    drawRows();
    rows.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
    if (!canAnimate(rows)) return;
    for (const element of list.children) fadeIn(element);
}

function drawView() {
    root.classList.toggle('extlib-gallery', state[getViewKey()] === 'gallery');
    for (const element of root.querySelectorAll('[data-view]')) element.setAttribute('aria-pressed', String(element.dataset.view === state[getViewKey()]));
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
    filters.replaceChildren(...[createGroup(t`Purpose`, 'purpose'), createGroup(t`Features`, 'uses')].filter(Boolean));
    if (focused) document.getElementById(focused)?.focus();
}

function drawScopes() {
    for (const element of root.querySelectorAll('[data-scope]')) {
        const scope = element.dataset.scope;
        const size = state.items.filter(x => isInScope(x, scope, state.saved)).length;
        element.setAttribute('aria-pressed', String(state.scope === scope));
        element.lastChild.replaceChildren(` ${size}`, ...scope === 'installed' && state.items.some(hasUpdate) ? [' ', icon('fa-circle-arrow-up', t`Updates available`)] : []);
        element.hidden = !size && ['official', 'third'].includes(scope);
    }
}

function getListNote() {
    if (!getListUrl()) return '';
    if (state.loading) return t`downloading...`;
    if (state.error) return state.copy ? t`refresh failed, last updated ${formatAge(state.copy.time)}` : t`download failed`;
    return state.copy ? t`updated ${formatAge(state.copy.time)}` : t`not downloaded`;
}

function draw({ animated = false } = {}) {
    if (!popup) return;
    const scroll = rows.scrollTop;
    search.value = state.query;
    order.replaceChildren(...getScopedOrders().map(x => h('option', { value: x, selected: x === getActiveOrder() }, getOrders()[x])));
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

/** Whoever looks at the installed extensions wants to know about updates. */
function checkOnce() {
    if (state.scope === 'installed' && !wasChecked()) startUpdateCheck();
}

function createWindow() {
    const onSearch = () => {
        state.query = search.value;
        order.disabled = Boolean(state.query);
        drawRows();
        rows.scrollTop = 0;
    };
    const onOrder = () => {
        const key = getOrderKey();
        state[key] = /** @type {Order} */ (order.value);
        accountStorage.setItem(STORAGE_KEYS[key], state[key]);
        drawRowsAnimated();
    };
    const onScope = scope => {
        state.scope = scope;
        draw({ animated: true });
        checkOnce();
    };
    const createViewButton = (name, symbol, label) => h('button', { type: 'button', 'data-view': name, title: label, 'aria-label': label, onclick: () => setView(name) }, icon(symbol));

    search = h('input', { class: 'text_pole', type: 'search', placeholder: t`Search by name, tag or /command`, 'aria-label': t`Search extensions`, oninput: onSearch });
    order = h('select', { class: 'text_pole', 'aria-label': t`Sort extensions`, onchange: onOrder });
    count = h('span', { class: 'extlib-count', role: 'status' });
    filters = h('div', { class: 'extlib-filters' });
    listName = h('div', { class: 'extlib-list' });
    bar = h('div', { class: 'extlib-bar', tabindex: '-1' }, h('span', { role: 'status' }), h('div', { class: 'extlib-actions' }), createAutoUpdateChoice());
    list = h('div', {});
    rows = h('div', { class: 'extlib-rows', onkeydown: onRowsKeyDown }, bar, list);
    pane = h('div', { class: 'extlib-pane', tabindex: '-1' });
    root = h('div', { class: 'extlib' },
        h('div', { class: 'extlib-top' }, h('h2', {}, t`Extension library`), listName),
        h('div', { class: 'extlib-tools' },
            h('div', { class: 'extlib-find' }, search, order,
                h('div', { class: 'extlib-views', role: 'group', 'aria-label': t`View` }, createViewButton('gallery', 'fa-grip', t`Gallery`), createViewButton('list', 'fa-list', t`List`))),
            h('div', { class: 'extlib-scopebar' },
                h('div', { class: 'extlib-scopes', role: 'group', 'aria-label': t`Filter` },
                    Object.entries(getScopes()).map(([scope, label]) => h('button', { type: 'button', 'data-scope': scope, onclick: () => onScope(scope) }, label, h('span', {})))),
                count),
            filters),
        h('div', { class: 'extlib-body' }, rows, pane));
}

/**
 * Opens the extension library.
 * @param {object} [options]
 * @param {string} [options.listUrl] A list the user has loaded elsewhere. The library suggests it, but does not contact it
 * @param {Scope} [options.scope] Which extensions to show first
 * @returns {Promise<void>} Resolves when the library is closed
 */
export async function openExtensionLibrary({ listUrl = '', scope = 'all' } = {}) {
    if (popup) return;
    createWindow();
    clearFilters();
    Object.assign(state, {
        scope,
        pane: listUrl && listUrl !== getListUrl() ? 'list' : 'start',
        suggestedUrl: listUrl,
        selected: null,
        error: '',
        saved: new Set(getLibrarySettings().saved),
        view: accountStorage.getItem(STORAGE_KEYS.view) === 'list' ? 'list' : 'gallery',
        manageView: accountStorage.getItem(STORAGE_KEYS.manageView) === 'gallery' ? 'gallery' : 'list',
        order: accountStorage.getItem(STORAGE_KEYS.order) ?? 'stars',
        manageOrder: accountStorage.getItem(STORAGE_KEYS.manageOrder) ?? 'name',
    });
    // On a phone, focusing the field would open the keyboard
    popup = new Popup(root, POPUP_TYPE.DISPLAY, '', { wide: true, leftAlign: true, onOpen: () => { if (!isNarrow()) search.focus(); } });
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
        checkOnce();
        if (await shouldRefresh(state.copy)) refreshList();
        await popup.show();
    } finally {
        popup = null;
        pictureUrls.forEach(url => URL.revokeObjectURL(url));
        pictureUrls.clear();
    }
    if (isReloadNeeded() || getExtensionStates().some(isPending)) {
        toastr.info(t`Click to reload the page and apply the changes.`, t`Extensions state changed`, { timeOut: 10_000, onclick: () => location.reload() });
    }
}
