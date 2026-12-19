import { eventSource, event_types } from '../../../script.js';
import { PROFILE_KINDS } from '../../connection-profiles/model.js';
import { getProfileById } from '../../connection-profiles/store.js';
import { t } from '../../i18n.js';
import { listDecisionProfiles } from './service.js';
import { getDecisionSettings, isDecisionModelsEnabled } from './settings.js';

/**
 * Shows a way to choose decisions only while the extension is switched on.
 * @param {HTMLElement|null} element Option or block
 */
export function toggleDecisionElement(element) {
    if (element) element.style.display = isDecisionModelsEnabled() ? '' : 'none';
}

/**
 * Fills a select with the connections that can answer decisions, and keeps it up to date when profiles change.
 * @param {HTMLSelectElement|null} select Select to fill
 * @param {object} options Options
 * @param {() => string|undefined} options.getValue Gets the saved profile id. Empty: the default decision profile.
 * @param {(profileId: string) => void} options.setValue Saves the selected profile id
 * @param {string} [options.emptyLabel] What it means to select nothing
 * @param {(profile: any) => void} [options.onShow] Gets the profile that answers now, when it is shown or changed. Nothing if there is none.
 * @returns {() => void} Shows the saved value again, for when it was changed elsewhere
 */
export function initDecisionProfileSelect(select, { getValue, setValue, emptyLabel = t`Default decision profile`, onShow = () => { } }) {
    if (!select) return () => { };
    const show = () => onShow(isDecisionModelsEnabled() ? getProfileById(getValue() || getDecisionSettings().profileId) : null);
    const refresh = () => {
        const value = getValue() || '';
        show();
        select.disabled = !isDecisionModelsEnabled();
        if (select.disabled) {
            select.replaceChildren(new Option(t`Decision Models is disabled`, value));
            return;
        }
        const profiles = listDecisionProfiles();
        const options = /** @type {HTMLElement[]} */ ([new Option(emptyLabel, '')]);
        for (const [kind, label] of [[PROFILE_KINDS.DECISION, t`Decision models`], [PROFILE_KINDS.COMPLETION, t`Connection profiles (slower)`]]) {
            const group = document.createElement('optgroup');
            group.label = label;
            group.append(...profiles.filter(x => x.kind === kind).map(x => new Option(x.name, x.id)));
            if (group.childElementCount) options.push(group);
        }
        if (value && !profiles.some(x => x.id === value)) {
            // A deleted profile stays visible as such. Showing the default instead would hide why nothing is decided.
            options.push(new Option(t`Missing profile`, value));
        }
        select.replaceChildren(...options);
        select.value = value;
    };
    select.addEventListener('change', () => {
        setValue(select.value);
        show();
    });
    for (const event of [event_types.CONNECTION_PROFILE_CREATED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED, event_types.DECISION_PROFILE_CHANGED]) {
        eventSource.on(event, refresh);
    }
    refresh();
    return refresh;
}
