/** The page of one extension: what it is, how to try it, what it touches, and what can be done with it. */
import { t } from '../i18n.js';
import { getRepositoryKey, TOUCHES_QUESTIONS } from './catalog.js';
import { createChips, createMarker, getOrigins, sortTags } from './chips.js';
import { createCover, createPicture, createTile } from './covers.js';
import { button, formatAge, formatDate, formatNumber, h, icon, link, prose } from './dom.js';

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
 * @property {(item: LibraryItem) => Promise<void>} remove
 * @property {() => void} manage
 * @property {() => void} reload
 */

/** Loaded and wanted states differ until the next reload. */
export const isPending = ({ enabled, active, error }) => enabled !== active && !error;

const section = (title, ...children) => h('section', {}, h('h4', {}, title), children);

/** @param {LibraryItem} item */
function createFacts(item) {
    const { stars, trend, changed, release, archived } = item.signals;
    if (item.origin === 'core') return h('p', { class: 'extlib-facts' }, h('span', {}, icon('fa-cube'), ' ', t`Comes with SillyTavern and updates together with it`));
    if (stars === undefined && !changed) return h('p', { class: 'extlib-quiet' }, t`There are no stars or dates for this extension.`);
    return h('p', { class: 'extlib-facts' },
        archived ? h('span', { class: 'extlib-warn' }, icon('fa-box-archive'), ' ', t`Archived: its author no longer works on it`) : null,
        stars !== undefined ? h('span', {}, icon('fa-star', t`Stars`), ` ${formatNumber(stars)}`, trend > 0 ? h('small', {}, ' ', t`+${formatNumber(trend)} in 30 days`) : null) : null,
        changed ? h('span', { title: formatDate(changed) }, t`Changed ${formatAge(changed)}`) : null,
        h('span', {}, release ? t`Release ${release.tag}, ${formatDate(release.date)}` : t`No releases`));
}

/** @param {LibraryItem} item */
function createTouches({ origin, touches }) {
    const title = t`What it touches`;
    if (!touches) return section(title, h('p', { class: 'extlib-quiet' }, t`Not answered yet. Look at the source, or ask the author.`));
    const labels = {
        network: t`Sends anything out`, cost: t`Needs a key or costs money`, data: t`Changes your chats or files`,
        tools: t`Gives the model tools`, code: t`Loads more code`, plugin: t`Needs a server plugin`,
    };
    const answers = { yes: t`Yes`, no: t`No`, depends: t`Depends` };
    let source = '';
    if (origin !== 'core') {
        source = touches.statedBy === 'author'
            ? touches.version ? t`Stated by the author for version ${touches.version}.` : t`Stated by the author.`
            : touches.version ? t`Noted for version ${touches.version} by the people who keep this list. The author has not confirmed it.` : t`Noted by the people who keep this list. The author has not confirmed it.`;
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
    const status = installed.error ? h('p', { class: 'extlib-warn' }, installed.error)
        : pending ? h('p', {}, installed.enabled ? t`It will be loaded after a reload.` : t`It will be off after a reload.`)
            : !installed.enabled ? h('p', {}, t`This extension is turned off.`) : null;
    const openSettings = installed.active ? actions.getSettingsOpener(item) : null;
    return h('footer', {}, status,
        h('div', { class: 'extlib-actions' },
            pending ? button(t`Reload now`, actions.reload, { class: 'extlib-primary' }) : null,
            openSettings ? button(t`Open settings`, openSettings) : null,
            button(installed.enabled ? t`Turn off` : t`Turn on`, event => {
                event.currentTarget.disabled = true;
                return actions.setEnabled(item, !installed.enabled);
            }),
            item.origin === 'core' ? null : [button(t`Remove`, () => actions.remove(item)), button(t`Updates and branches`, actions.manage)]));
}

/**
 * @param {LibraryItem} item
 * @param {PageActions} actions
 */
function createFooter(item, actions) {
    if (item.installed) return createInstalledFooter(item, actions);
    if (item.conflict) {
        return h('footer', {}, h('p', {}, t`The folder that this extension needs is already used by ${item.conflict.manifest.display_name || item.conflict.name}, which came from ${getRepositoryKey(item.conflict.url) || t`an unknown address`}. That can be a different extension, or the same one from another address.`));
    }
    const install = (label, forAll, props) => button(label, async event => {
        const buttons = event.currentTarget.parentElement.querySelectorAll('button');
        buttons.forEach(x => { x.disabled = true; });
        event.currentTarget.textContent = t`Installing`;
        await actions.install(item, forAll);
    }, props);
    return h('footer', {},
        h('p', {}, icon('fa-triangle-exclamation'), ' ', t`An extension can read and change everything in SillyTavern, including chats and settings.`,
            item.origin === 'third' ? [' ', t`Being on a list does not mean that somebody checked the code.`] : null),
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
    const images = item.images.filter(x => pictures || x.src.startsWith(`${location.origin}/`));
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
        about ? about.split(/\n{2,}/).map(x => h('p', {}, prose(x))) : h('p', { class: 'extlib-quiet' }, t`This extension does not describe itself.`),
        figures,
        item.steps.length ? section(t`Try it`, item.steps.length > 1 ? h('ol', { class: 'extlib-steps' }, item.steps.map(x => h('li', {}, prose(x)))) : h('p', {}, prose(item.steps[0]))) : null,
        item.notes.length ? section(t`Good to know`, h('ul', { class: 'extlib-steps' }, item.notes.map(x => h('li', {}, prose(x))))) : null,
        item.commands.length ? section(t`Commands`, h('p', { class: 'extlib-commands' }, item.commands.map(x => [h('code', {}, x), ' ']))) : null,
        createTouches(item),
        item.docs ? h('p', {}, link(t`Full guide in the documentation`, item.docs)) : null),
    createFooter(item, actions)];
}
