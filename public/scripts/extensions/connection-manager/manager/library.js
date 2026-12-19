import { SVGInject } from '../../../../lib.js';
import { createModelIcon } from '../../../../script.js';
import { getProfileKind, PROFILE_KINDS } from '../../../connection-profiles/model.js';
import { t } from '../../../i18n.js';
import { isDecisionModelsEnabled } from '../../decision-models/settings.js';
import { button, create, icon } from './dom.js';
import { getFieldEffect, getSavedValues, matchesSearch } from './fields.js';
import { summarizeValues } from './format.js';

/** @type {Map<string, Element|null>} Loaded logos by API, null if there is none */
const logos = new Map();

/** @type {Map<string, Promise<void>>} Logos that were requested */
const logoRequests = new Map();

/** Symbols for how a profile is presented */
export const PRESENTATION_ICONS = { decision: 'fa-code-branch', adaptive: 'fa-wand-magic-sparkles', partial: 'fa-puzzle-piece', completion: 'fa-plug', unknown: 'fa-circle-question' };

/**
 * How a profile is presented. Without a connection it is partial: it only changes some settings of the current setup.
 * @param {Record<string, any>} profile Connection profile
 * @returns {'completion'|'partial'|'decision'|'adaptive'|'unknown'} Presentation
 */
export function getPresentation(profile) {
    const kind = getProfileKind(profile);
    if (kind !== PROFILE_KINDS.COMPLETION) return kind;
    const isComplete = profile.connectionProfileId || getFieldEffect(profile, 'api') === 'set' || getFieldEffect(profile, 'custom-connection') === 'set';
    return isComplete ? 'completion' : 'partial';
}

/**
 * Creates the icon of a profile: the logo of its provider, or a symbol for its kind.
 * @param {Record<string, any>} profile Connection profile
 * @returns {HTMLElement} Icon
 */
export function createProfileIcon(profile) {
    const presentation = getPresentation(profile);
    const holder = create('span', { class: `cpm-icon cpm-icon-${presentation}`, 'aria-hidden': 'true' }, [icon(PRESENTATION_ICONS[presentation])]);
    // The logo of custom connections is a question mark, which looks like a problem here
    if (presentation === 'completion' && profile.api && profile.api !== 'custom') {
        const showLogo = () => {
            const logo = logos.get(profile.api);
            if (logo) holder.replaceChildren(logo.cloneNode(true));
        };
        if (logos.has(profile.api)) {
            showLogo();
        } else {
            // Not every API has a logo. The symbol stays until the logo is there.
            if (!logoRequests.has(profile.api)) logoRequests.set(profile.api, loadLogo(profile.api));
            void logoRequests.get(profile.api).then(showLogo);
        }
    }
    return holder;
}

/**
 * Loads the logo of an API once, so that drawing the list again does not flicker.
 * @param {string} api API of a profile
 */
async function loadLogo(api) {
    const image = createModelIcon(api);
    image.alt = '';
    const holder = create('span', {}, [image]);
    try {
        await image.decode();
        await SVGInject(image);
        logos.set(api, holder.firstElementChild);
    } catch {
        logos.set(api, null);
    }
}

/**
 * The second line of a profile in lists.
 * @param {Record<string, any>} profile Connection profile
 * @returns {string} Short description of what it is
 */
export function getSubtitle(profile) {
    switch (getPresentation(profile)) {
        case 'decision': return t`Decision model`;
        case 'adaptive': return t`Adaptive`;
        case 'partial': return summarizeValues(getSavedValues(profile)) || t`Changes nothing yet`;
        case 'unknown': return t`Made by a newer version`;
        default: return profile['custom-connection']?.settings?.custom_model || profile.model || (profile.connectionProfileId ? t`Uses a shared connection` : t`Keeps the current model`);
    }
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @returns {(Node|false)[]} Content of the library
 */
export function renderLibrary(manager) {
    const profiles = manager.operations.list();
    const found = profiles.filter(profile => matchesSearch(profile, manager.query));
    const favorites = found.filter(profile => manager.favorites.has(profile.id));
    const others = found.filter(profile => !manager.favorites.has(profile.id));
    const isPartial = (profile) => getPresentation(profile) === 'partial';

    const search = create('input', {
        type: 'search', class: 'text_pole', 'data-key': 'search', placeholder: t`Search profiles...`, 'aria-label': t`Search profiles`,
        on: { input: () => manager.search(search.value) },
    });
    search.value = manager.query;

    const list = create('div', { class: 'cpm-list', 'data-scroll': 'library' }, [
        ...renderGroup(manager, t`Favorites`, favorites),
        ...renderGroup(manager, t`Profiles`, others.filter(profile => !isPartial(profile))),
        ...renderGroup(manager, t`Partial profiles`, others.filter(isPartial)),
        !found.length && create('p', { class: 'cpm-empty', text: profiles.length ? t`No profile matches the search.` : t`No profiles yet. Connect as usual, then save the current setup as a profile.` }),
    ]);

    const suggestions = manager.getSuggestions();
    return [
        search,
        list,
        (suggestions.length > 0 || manager.operations.getLastOrganize?.()) && button({ key: 'organize', icon: 'fa-broom', text: suggestions.length ? t`Organize profiles (${suggestions.length})` : t`Organize profiles`, title: t`See which profiles could share something`, attributes: { 'aria-pressed': String(manager.isOrganizing) }, onClick: () => manager.organize() }),
        create('div', { class: 'cpm-library-actions' }, [
            button({ key: 'create', icon: 'fa-plus', text: t`Save as new profile`, title: t`Save the current setup as a new profile`, class: 'menu_button_default', onClick: () => manager.operations.create() }),
            manager.operations.save && isDecisionModelsEnabled() && button({ key: 'create-decision', icon: PRESENTATION_ICONS.decision, title: t`New decision model`, onClick: () => manager.editSpecial('decision') }),
            manager.operations.save && isDecisionModelsEnabled() && button({ key: 'create-adaptive', icon: PRESENTATION_ICONS.adaptive, title: t`New adaptive profile`, onClick: () => manager.editSpecial('adaptive') }),
            manager.operations.importProfiles && button({ key: 'import', icon: 'fa-file-import', title: t`Import profiles`, onClick: () => manager.importProfiles() }),
            manager.operations.exportProfiles && button({ key: 'export', icon: 'fa-file-export', title: t`Export profiles`, disabled: !profiles.length, onClick: () => manager.exportProfiles() }),
        ]),
    ];
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {string} title Title
 * @param {Record<string, any>[]} profiles Profiles in this group
 * @returns {Node[]} Group, or nothing if it is empty
 */
function renderGroup(manager, title, profiles) {
    if (!profiles.length) return [];
    const selectedId = manager.operations.getSelectedId();
    return [
        create('h4', { class: 'cpm-group-title' }, [create('span', { text: title }), create('span', { text: String(profiles.length) })]),
        ...profiles.map(profile => create('button', {
            type: 'button',
            class: 'cpm-row interactable',
            'data-key': `profile:${profile.id}`,
            'aria-current': !manager.isOrganizing && profile.id === manager.viewedId ? 'true' : undefined,
            on: {
                click: () => manager.view(profile.id),
                keydown: moveFocusInList,
            },
        }, [
            createProfileIcon(profile),
            create('span', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: profile.name }),
                create('small', { text: getSubtitle(profile) }),
            ]),
            profile.id === selectedId && create('span', { class: 'cpm-dot', title: t`In use`, role: 'img', 'aria-label': t`In use` }),
        ])),
    ];
}

/**
 * Arrow keys move between the profiles in the list.
 * @param {KeyboardEvent} event Keyboard event
 */
function moveFocusInList(event) {
    const offset = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!offset) return;
    event.preventDefault();
    const row = /** @type {HTMLElement} */(event.currentTarget);
    const rows = /** @type {HTMLElement[]} */([...row.parentElement.querySelectorAll('.cpm-row')]);
    rows[rows.indexOf(row) + offset]?.focus();
}
