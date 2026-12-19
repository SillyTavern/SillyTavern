import { eventSource, event_types } from '../../script.js';
import { t } from '../i18n.js';
import { listDecisionProfiles } from './service.js';

/**
 * Fills a select with the connections that can answer decisions, and keeps it up to date when profiles change.
 * @param {HTMLSelectElement|null} select Select to fill
 * @param {object} options Options
 * @param {() => string|undefined} options.getValue Gets the saved profile id. Empty: the default decision profile.
 * @param {(profileId: string) => void} options.setValue Saves the selected profile id
 * @returns {() => void} Shows the saved value again, for when it was changed elsewhere
 */
export function initDecisionProfileSelect(select, { getValue, setValue }) {
    if (!select) return () => { };
    const refresh = () => {
        const value = getValue() || '';
        const profiles = listDecisionProfiles();
        const options = [new Option(t`Default decision profile`, ''), ...profiles.map(x => new Option(x.name, x.id))];
        if (value && !profiles.some(x => x.id === value)) {
            // A deleted profile stays visible as such. Showing the default instead would hide why nothing is decided.
            options.push(new Option(t`Missing profile`, value));
        }
        select.replaceChildren(...options);
        select.value = value;
    };
    select.addEventListener('change', () => setValue(select.value));
    for (const event of [event_types.CONNECTION_PROFILE_CREATED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED]) {
        eventSource.on(event, refresh);
    }
    refresh();
    return refresh;
}
