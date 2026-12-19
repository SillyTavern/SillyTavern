import { power_user } from '../power-user.js';

/**
 * Settings of everything that uses decisions. Nothing is asked until the user switches a feature on.
 *
 * @typedef {object} DecisionSettings
 * @property {string} profileId Connection for every feature that has none of its own. Empty: none, and never the active connection instead.
 * @property {number} timeout Time for one decision, in milliseconds
 * @property {WorldInfoDecisionSettings} worldInfo World Info entries with a condition
 * @property {GroupDecisionSettings} groups Who speaks next in a group
 * @property {RoutingSettings} routing Which connection writes the reply
 */

/**
 * @typedef {object} WorldInfoDecisionSettings
 * @property {string} profileId Connection. Empty: the default one.
 * @property {number} timeout Time for all conditions of one scan step, in milliseconds
 * @property {number} threshold Yes-likelihood from which a condition is met, for connections that report one
 * @property {'continue'|'stop'} unresolved What to do if conditions could not be checked: write without these entries, or do not write
 */

/**
 * @typedef {object} GroupDecisionSettings
 * @property {string} profileId Connection. Empty: the default one.
 * @property {number} messages How many recent messages are shown to the model
 * @property {number} maxReplies How many characters may reply in a row before it is the user's turn
 * @property {'natural'|'list'|'pooled'} fallback Order to use when there is no decision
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
    worldInfo: Object.freeze({ profileId: '', timeout: 60000, threshold: 0.5, unresolved: 'continue' }),
    groups: Object.freeze({ profileId: '', messages: 12, maxReplies: 1, fallback: 'natural' }),
    routing: Object.freeze({ profileId: '', characters: {}, groups: {}, swipe: 'preserve', messages: 8 }),
});

/**
 * Gets the settings. Values missing in older settings are filled in, so the returned object can be changed and saved.
 * @returns {DecisionSettings} Settings object
 */
export function getDecisionSettings() {
    const settings = power_user.decisions ??= /** @type {any} */ ({});
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (value && typeof value === 'object') {
            settings[key] = Object.assign(structuredClone(value), settings[key]);
        } else {
            settings[key] ??= value;
        }
    }
    return settings;
}
