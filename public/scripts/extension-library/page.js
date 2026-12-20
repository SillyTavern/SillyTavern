/** The page of one extension: what it is, how to try it, what it touches, and what can be done with it. */
import { t } from '../i18n.js';
import { versionCompare } from '../utils.js';
import { getRepositoryKey, TOUCHES_QUESTIONS } from './catalog.js';
import { createChips, createMarker, getOrigins, sortTags } from './chips.js';
import { createCover, createPicture, createTile } from './covers.js';
import { button, formatAge, formatDate, formatNumber, h, icon, isOwnFile, link, prose } from './dom.js';

/** @typedef {import('./inventory.js').LibraryItem} LibraryItem */

/**
 * @typedef {object} PageActions
 * @property {Record<string, import('./catalog.js').LibraryTag>} tags
 * @property {boolean} pictures Whether pictures from the list are wanted
 * @property {boolean} canInstallForAll
 * @property {(item: LibraryItem) => boolean} isSaved
 * @property {(item: LibraryItem) => boolean} toggleSaved Returns whether it is saved now
 * @property {(tag: string) => void} filterTag
 * @property {(item: LibraryItem) => (() => void)|null} getSettingsOpener
 * @property {(item: LibraryItem, forAll: boolean) => Promise<void>} install
 * @property {(item: LibraryItem, enabled: boolean) => Promise<void>} setEnabled
 * @property {((item: LibraryItem) => Promise<void>)|null} remove
 * @property {(item: LibraryItem) => HTMLElement|null} createUpdateButton
 * @property {(item: LibraryItem) => boolean} isUpdated Whether an update was installed that only runs after a reload
 * @property {(item: LibraryItem) => HTMLElement|null} createInstallation
 * @property {() => void} reload
 */

/** Loaded and wanted states differ until the next reload. */
export const isPending = ({ enabled, active, error }) => enabled !== active && !error;

export const section = (title, ...children) => h('section', {}, h('h4', {}, title), children);

/** @param {LibraryItem} item */
function createFacts(item) {
    const { stars, trend, changed, release, archived } = item.signals;
    if (item.origin === 'core') return h('p', { class: 'extlib-facts' }, h('span', {}, icon('fa-cube'), ' ', t`Updated with SillyTavern`));
    if (stars === undefined && !changed) return h('p', { class: 'extlib-quiet' }, t`No repository data available.`);
    return h('p', { class: 'extlib-facts' },
        archived ? h('span', { class: 'extlib-warn' }, icon('fa-box-archive'), ' ', t`Archived by the author`) : null,
        stars !== undefined ? h('span', {}, icon('fa-star', t`Stars`), ` ${formatNumber(stars)}`, trend > 0 ? h('small', {}, ' ', t`+${formatNumber(trend)} in 30 days`) : null) : null,
        changed ? h('span', { title: formatDate(changed) }, t`Updated ${formatAge(changed)}`) : null,
        h('span', {}, release ? t`Release ${release.tag}, ${formatDate(release.date)}` : t`No releases`));
}

/** @param {LibraryItem} item */
function createTouches({ origin, touches, installed, signals }) {
    const title = t`Access and requirements`;
    if (!touches) return section(title, h('p', { class: 'extlib-quiet' }, t`No information available. Check the source code before installing.`));
    const labels = {
        network: t`Sends or downloads data`, cost: t`Requires a key or costs money`, data: t`Changes chats or files`,
        tools: t`Adds function tools`, code: t`Runs additional code`, plugin: t`Requires a server plugin`,
    };
    const answers = { yes: t`Yes`, no: t`No`, depends: t`Depends` };
    let source = '';
    if (origin !== 'core') {
        source = touches.statedBy === 'author'
            ? touches.version ? t`Provided by the author for version ${touches.version}.` : t`Provided by the author.`
            : touches.version ? t`Provided by the list maintainers for version ${touches.version}. Not confirmed by the author.` : t`Provided by the list maintainers. Not confirmed by the author.`;
        const version = installed?.manifest.version || signals.version;
        if (touches.version && version && !versionCompare(touches.version, version)) source += ' ' + t`Current version: ${version}.`;
    }
    return section(title, source ? h('p', { class: 'extlib-quiet' }, source) : null, h('dl', { class: 'extlib-touches' }, TOUCHES_QUESTIONS.map(question => {
        const { answer, note } = touches.answers[question] ?? {};
        return h('div', {}, h('dt', {}, labels[question]), h('dd', {}, answer ? h('b', {}, answers[answer], note ? '.' : '') : t`Unknown`, note ? [' ', prose(note)] : null));
    })));
}

/**
 * @param {LibraryItem} item
 * @param {PageActions} actions
 */
function createInstalledFooter(item, actions) {
    const { installed } = item;
    const pending = isPending(installed);
    const updated = actions.isUpdated(item);
    const status = installed.error ? h('p', { class: 'extlib-warn' }, installed.error)
        : pending ? h('p', {}, installed.enabled ? t`Reload to enable.` : t`Reload to disable.`)
            : updated ? h('p', {}, t`Reload the page to apply updates`)
                : !installed.enabled ? h('p', {}, t`This extension is disabled.`) : null;
    const openSettings = installed.active ? actions.getSettingsOpener(item) : null;
    return h('footer', {}, status,
        h('div', { class: 'extlib-actions' },
            pending || updated ? button(t`Reload`, actions.reload, { class: 'extlib-primary' }) : null,
            actions.createUpdateButton(item),
            openSettings ? button(t`Open settings`, openSettings) : null,
            button(installed.enabled ? t`Disable` : t`Enable`, event => {
                event.currentTarget.disabled = true;
                return actions.setEnabled(item, !installed.enabled);
            }),
            actions.remove ? button(t`Delete`, () => actions.remove(item)) : null));
}

/**
 * @param {LibraryItem} item
 * @param {PageActions} actions
 */
function createFooter(item, actions) {
    if (item.installed) return createInstalledFooter(item, actions);
    if (item.conflict) {
        return h('footer', {}, h('p', {}, t`Cannot be installed. Its folder is already used by ${item.conflict.manifest.display_name || item.conflict.name} from ${getRepositoryKey(item.conflict.url) || t`an unknown source`}.`));
    }
    const install = (label, forAll, props) => button(label, async event => {
        const buttons = event.currentTarget.parentElement.querySelectorAll('button');
        buttons.forEach(x => { x.disabled = true; });
        event.currentTarget.textContent = t`Installing...`;
        await actions.install(item, forAll);
    }, props);
    return h('footer', {},
        h('p', {}, icon('fa-triangle-exclamation'), ' ', t`Extensions can read and change all data in SillyTavern, including chats and settings.`,
            item.origin === 'third' ? [' ', t`Only install extensions from sources you trust.`] : null),
        h('div', { class: 'extlib-actions' }, install(t`Install`, false, { class: 'extlib-primary' }), actions.canInstallForAll ? install(t`Install for all users`, true) : null));
}

/**
 * @param {LibraryItem} item
 * @param {PageActions} actions
 * @returns {HTMLElement[]} The page and its action bar
 */
export function createPage(item, actions) {
    const { tags, pictures } = actions;
    const isCore = item.origin === 'core';
    const saveLabel = saved => saved ? t`Saved` : t`Save`;
    const save = button([icon('fa-bookmark'), h('span', {}, saveLabel(actions.isSaved(item)))], () => {
        const saved = actions.toggleSaved(item);
        save.setAttribute('aria-pressed', String(saved));
        save.lastChild.textContent = saveLabel(saved);
    }, { 'aria-pressed': String(actions.isSaved(item)) });

    // Pictures of an installed extension are always fine, the others belong to the list
    const images = item.images.filter(x => pictures || isOwnFile(x.src));
    const figures = images.map(({ src, caption }) => {
        const figure = h('figure', {});
        figure.append(createPicture(src, caption, () => figure.remove()), ...caption ? [h('figcaption', { class: 'extlib-quiet' }, caption)] : []);
        return figure;
    });
    if (!figures.length && item.cover && pictures) figures.push(h('figure', {}, createCover(item, tags, pictures)));

    const about = item.about || item.description;
    // Owners can have the same name on different sites
    const host = item.url ? new URL(item.url).host : '';
    const owner = !host || host === 'github.com' ? t`by ${item.owner}` : t`by ${item.owner} on ${host}`;
    const origin = h('p', { class: 'extlib-quiet extlib-origin' }, createMarker(item), getOrigins()[item.origin].label,
        !isCore && item.owner ? [' · ', owner] : null, item.url ? [' · ', link(t`Source`, item.url)] : null);
    return [h('article', {},
        h('header', {}, createTile(item, tags), h('div', {}, h('h3', {}, item.name), origin), save),
        item.tags.length ? createChips(sortTags(item.tags, tags), tags, { onToggle: actions.filterTag }) : null,
        createFacts(item),
        about ? about.split(/\n{2,}/).map(x => h('p', {}, prose(x))) : h('p', { class: 'extlib-quiet' }, t`No description available.`),
        figures,
        item.steps.length ? section(t`Getting started`, item.steps.length > 1 ? h('ol', { class: 'extlib-steps' }, item.steps.map(x => h('li', {}, prose(x)))) : h('p', {}, prose(item.steps[0]))) : null,
        item.notes.length ? section(t`Notes`, h('ul', { class: 'extlib-steps' }, item.notes.map(x => h('li', {}, prose(x))))) : null,
        item.commands.length ? section(t`Commands`, h('p', { class: 'extlib-commands' }, item.commands.map(x => [h('code', {}, x), ' ']))) : null,
        createTouches(item),
        actions.createInstallation(item),
        item.docs ? h('p', {}, link(t`Documentation`, item.docs)) : null),
    createFooter(item, actions)];
}
