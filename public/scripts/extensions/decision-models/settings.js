import { event_types, eventSource, saveSettingsDebounced } from '../../../script.js';
import { extension_settings } from '../../extensions.js';
import { CONDITION_FALLBACKS } from './entry-text.js';

/** Folder of this extension, which is also its id in the list of extensions that are switched off */
export const MODULE_NAME = 'decision-models';

/**
 * Settings of everything that uses decisions. Nothing is asked until the user switches a feature on.
 *
 * @typedef {object} DecisionSettings
 * @property {string} profileId Connection for every feature that has none of its own. Empty: none, and never the active connection instead.
 * @property {number} timeout Time for one decision, in milliseconds
 * @property {WorldInfoDecisionSettings} worldInfo World Info entries with a condition
 * @property {RoutingSettings} routing Which connection writes the reply
 * @property {{useGpu: boolean}} local How the local model runs
 */

/**
 * @typedef {object} WorldInfoDecisionSettings
 * @property {string} profileId Connection. Empty: the default one.
 * @property {number} timeout Time for all conditions of one reply, in milliseconds
 * @property {number} maxRequests Requests for all conditions of one reply. 0: no limit.
 * @property {number} threshold Yes-likelihood from which a condition is met, for connections that report one
 * @property {string} fallback What an entry without a condition is judged by, see `CONDITION_FALLBACKS`
 * @property {string} fallbackPrompt Text around it. Empty: the default one.
 * @property {'continue'|'stop'} unresolved What to do if conditions could not be checked: write without these entries, or do not write
 */

/**
 * @typedef {object} RoutingSettings
 * @property {string} profileId Adaptive profile for all chats. Empty: the active connection writes.
 * @property {Record<string, string>} characters Adaptive profile by character avatar
 * @property {Record<string, string>} groups Adaptive profile by group id
 * @property {'preserve'|'reroute'} swipe Whether a swipe keeps the connection that wrote the message, or decides again
 * @property {number} messages How many recent messages are shown to the model
 */

/** @type {Readonly<DecisionSettings>} */
const DEFAULT_SETTINGS = Object.freeze({
    profileId: '',
    timeout: 30000,
    worldInfo: Object.freeze({ profileId: '', timeout: 60000, maxRequests: 50, threshold: 0.5, fallback: CONDITION_FALLBACKS.KEYWORDS, fallbackPrompt: '', unresolved: 'continue' }),
    routing: Object.freeze({ profileId: '', characters: {}, groups: {}, swipe: 'preserve', messages: 8 }),
    local: Object.freeze({ useGpu: true }),
});

/**
 * Gets the settings. Values missing in older settings are filled in, so the returned object can be changed and saved.
 * @returns {DecisionSettings} Settings object
 */
export function getDecisionSettings() {
    const settings = extension_settings.decisionModels ??= /** @type {any} */ ({});
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (value && typeof value === 'object') {
            settings[key] = Object.assign(structuredClone(value), settings[key]);
        } else {
            settings[key] ??= value;
        }
    }
    return settings;
}

/**
 * Tells whether the user has this extension switched on. Everything outside of it that can use decisions asks this first, and works without them if not.
 * @returns {boolean} True if decisions can be asked
 */
export function isDecisionModelsEnabled() {
    return !extension_settings.disabledExtensions.includes(MODULE_NAME);
}

/**
 * Selects the connection that answers decisions, for every feature that has none of its own.
 * @param {string} profileId Profile id, or empty for none
 * @returns {Promise<void>}
 */
export async function setDefaultDecisionProfile(profileId) {
    const settings = getDecisionSettings();
    if (settings.profileId === profileId) return;
    settings.profileId = profileId;
    saveSettingsDebounced();
    await eventSource.emit(event_types.DECISION_PROFILE_CHANGED, profileId);
}
