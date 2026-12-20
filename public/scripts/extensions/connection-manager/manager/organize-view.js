import { t } from '../../../i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../popup.js';
import { createAssistRequest } from './assist.js';
import { button, create, icon } from './dom.js';
import { getFieldLabel } from './format.js';
import { createProfileIcon, getSubtitle } from './library.js';

/**
 * Reviews which profiles could share something. Nothing happens without a click on the button of a suggestion.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @returns {Node[]} Content of the area
 */
export function renderOrganize(manager) {
    const suggestions = manager.getSuggestions();
    const rank = { recommend: 0, possible: 1, separate: 3 };
    const sorted = [...suggestions].sort((a, b) => (rank[manager.assistance.get(a.id)] ?? 2) - (rank[manager.assistance.get(b.id)] ?? 2));
    const last = manager.operations.getLastOrganize?.();

    return [
        create('header', { class: 'cpm-hero' }, [
            create('h3', { class: 'cpm-name', text: t`Organize profiles` }),
            create('p', { text: t`Profiles that could share a connection or settings.` }),
            last && create('div', { class: 'cpm-hero-actions' }, [
                create('span', { text: last.type === 'connection' ? t`Connection shared between ${last.count} profiles.` : t`Partial profile added to the stack (disabled).` }),
                button({ key: 'undo', icon: 'fa-rotate-left', text: t`Undo`, disabled: manager.busy, onClick: () => manager.undoLastOrganize() }),
            ]),
            manager.operations.assist && suggestions.length > 1 && create('div', { class: 'cpm-hero-actions' }, [
                button({ key: 'assist', icon: 'fa-wand-magic-sparkles', text: t`Sort with a model`, disabled: manager.busy, onClick: () => manager.askForAssistance() }),
            ]),
        ]),
        create('div', { class: 'cpm-tab-content', 'data-scroll': 'organize' }, sorted.length
            ? sorted.map(suggestion => suggestion.type === 'connection' ? renderConnection(manager, suggestion) : renderVariants(manager, suggestion))
            : [create('p', { class: 'cpm-empty', text: t`Nothing to organize.` })]),
    ];
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {string} id Profile id
 * @param {Node|string|null} [detail] What is special about this profile
 * @param {HTMLElement|null} [control] Control in front of the profile
 * @returns {HTMLElement} Row
 */
function renderMember(manager, id, detail = null, control = null) {
    const profile = manager.operations.list().find(x => x.id === id);
    return create(control ? 'label' : 'div', { class: 'cpm-entry' }, [
        control,
        createProfileIcon(profile),
        create('span', { class: 'cpm-row-text' }, [create('span', { class: 'cpm-row-name', text: profile.name }), create('small', {}, [detail ?? getSubtitle(profile)])]),
    ]);
}

/**
 * @param {string[]} keys Field keys
 * @returns {string} Names of the settings
 */
const listFields = (keys) => keys.map(getFieldLabel).join(', ');

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {import('./organize.js').ConnectionSuggestion} suggestion Suggestion
 * @returns {HTMLElement} Card
 */
function renderConnection(manager, suggestion) {
    const left = manager.leftOut.get(suggestion.id) ?? new Set();
    const chosen = suggestion.members.filter(id => !left.has(id));
    return create('article', { class: 'cpm-suggestion' }, [
        renderTitle(manager, suggestion.id, t`${suggestion.members.length} profiles use the same connection`),
        create('p', { text: t`Sharing it lets you change the server and key for all of them at once.` }),
        create('div', { class: 'cpm-card' }, suggestion.members.map(id => {
            const box = create('input', { type: 'checkbox', 'data-key': `member:${suggestion.id}:${id}`, on: { change: () => manager.leaveOut(suggestion.id, id, !box.checked) } });
            box.checked = !left.has(id);
            return renderMember(manager, id, null, box);
        })),
        suggestion.separate.length > 0 && create('details', {}, [
            create('summary', { text: t`Similar profiles not included: ${suggestion.separate.length}` }),
            create('div', { class: 'cpm-card' }, suggestion.separate.map(({ id, because }) => renderMember(manager, id, t`Different: ${listFields(because)}`))),
        ]),
        create('div', { class: 'cpm-hero-actions' }, [
            button({ key: `share:${suggestion.id}`, icon: 'fa-link', text: t`Share between ${chosen.length} profiles`, class: 'menu_button_default', disabled: manager.busy || chosen.length < 2, onClick: () => manager.shareConnection(chosen) }),
            button({ key: `dismiss:${suggestion.id}`, text: t`Dismiss`, disabled: manager.busy, onClick: () => manager.dismissSuggestion(suggestion.id) }),
        ]),
    ]);
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {import('./organize.js').VariantSuggestion} suggestion Suggestion
 * @returns {HTMLElement} Card
 */
function renderVariants(manager, suggestion) {
    const base = manager.operations.list().find(x => x.id === suggestion.base);
    return create('article', { class: 'cpm-suggestion' }, [
        renderTitle(manager, suggestion.id, t`Similar to "${base.name}": ${suggestion.variants.length}`),
        create('p', { text: t`Their differences can be saved as partial profiles on top of "${base.name}".` }),
        create('div', { class: 'cpm-card' }, suggestion.variants.map(({ id, differences }) => create('div', { class: 'cpm-entry-line' }, [
            renderMember(manager, id, differences.length ? t`Different: ${listFields(differences)}` : t`No differences`),
            button({ key: `compare:${id}`, text: t`Compare`, class: 'cpm-small', onClick: () => manager.compareProfiles(id, suggestion.base) }),
            manager.operations.addVariantAsPartial && differences.length > 0 && button({ key: `partial:${id}`, icon: 'fa-puzzle-piece', text: t`Save as partial profile`, class: 'cpm-small', disabled: manager.busy, onClick: () => manager.addVariantAsPartial(suggestion.base, id) }),
        ]))),
        create('div', { class: 'cpm-hero-actions' }, [
            button({ key: `dismiss:${suggestion.id}`, text: t`Dismiss`, disabled: manager.busy, onClick: () => manager.dismissSuggestion(suggestion.id) }),
        ]),
    ]);
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {string} id Suggestion id
 * @param {string} text Title
 * @returns {HTMLElement} Title with the opinion of the model, if there is one
 */
function renderTitle(manager, id, text) {
    const opinions = { recommend: t`Model: belong together`, possible: t`Model: maybe`, separate: t`Model: keep separate` };
    const opinion = manager.assistance.get(id);
    return create('div', { class: 'cpm-section-head' }, [
        create('h4', { class: 'cpm-section-title', text }),
        opinion && create('span', { class: 'cpm-chip', text: opinions[opinion] }),
    ]);
}

/**
 * Shows what would be sent to a model and asks for permission.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {(import('./organize.js').ConnectionSuggestion|import('./organize.js').VariantSuggestion)[]} suggestions Suggestions to sort
 * @returns {Promise<ReturnType<typeof createAssistRequest>|null>} The approved request, or null
 */
export async function confirmAssistance(manager, suggestions) {
    const { destination } = manager.operations.assist;
    const names = create('input', { type: 'checkbox' });
    const preview = create('pre', { class: 'cpm-preview' });
    const build = () => createAssistRequest(suggestions, manager.operations.list(), { includeNames: names.checked });
    const update = () => { preview.textContent = JSON.stringify(build(), null, 2); };
    names.addEventListener('change', update);
    update();

    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: t`Sort suggestions with a model` }),
        create('p', {}, [icon('fa-paper-plane'), ' ', create('span', { text: t`Sent to: ${destination()}. The provider may charge for this request.` })]),
        create('label', { class: 'checkbox_label' }, [names, create('span', { text: t`Include profile names (may be private)` })]),
        create('p', { text: t`Request:` }),
        preview,
    ]);
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', { okButton: t`Send`, cancelButton: t`Cancel`, leftAlign: true, allowVerticalScrolling: true }).show();
    return result === POPUP_RESULT.AFFIRMATIVE ? build() : null;
}
