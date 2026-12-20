import { CUSTOM_CONNECTION_KEYS, getProfileMode, getSettingEffect, PROFILE_SETTINGS } from '../../../connection-profiles/composition.js';

/**
 * What a setup consists of, how its values are compared, and how they are shown. No side effects.
 */

/**
 * @typedef {object} SetupField
 * @property {string} key Name of the value. For settings a profile can save, this is the key in the profile.
 * @property {string} label English label, also the translation key
 * @property {string} icon Font Awesome icon
 * @property {'connection'|'generation'|'formatting'} group Section the field is shown in
 * @property {string[]} modes Profile modes that know this field, 'cc' and/or 'tc'
 * @property {boolean} [canClear] Whether an empty value has an effect of its own
 * @property {boolean} [generation] Generation setting. It comes from the settings preset, or from the `values` of a profile
 */

/** @type {SetupField[]} */
export const SETUP_FIELDS = [
    { key: 'api', label: 'API', icon: 'fa-plug', group: 'connection' },
    { key: 'custom-connection', label: 'Custom connection', icon: 'fa-server', group: 'connection' },
    { key: 'api-url', label: 'Server URL', icon: 'fa-link', group: 'connection' },
    { key: 'model', label: 'Model', icon: 'fa-microchip', group: 'connection' },
    { key: 'secret-id', label: 'Secret', icon: 'fa-key', group: 'connection' },
    { key: 'proxy', label: 'Proxy Preset', icon: 'fa-route', group: 'connection' },
    { key: 'openrouter-providers', label: 'OpenRouter Providers', icon: 'fa-list-ol', group: 'connection' },
    { key: 'prompt-post-processing', label: 'Prompt Post-Processing', icon: 'fa-shuffle', group: 'connection' },
    { key: 'additional-parameters', label: 'Additional Parameters', icon: 'fa-code', group: 'connection' },
    { key: 'preset', label: 'Settings Preset', icon: 'fa-sliders', group: 'generation' },
    { key: 'reasoning-effort', label: 'Reasoning Effort', icon: 'fa-brain', group: 'generation' },
    { key: 'temperature', label: 'Temperature', icon: 'fa-temperature-half', group: 'generation' },
    { key: 'top-p', label: 'Top P', icon: 'fa-chart-pie', group: 'generation' },
    { key: 'response-length', label: 'Response (tokens)', icon: 'fa-align-left', group: 'generation' },
    { key: 'streaming', label: 'Streaming', icon: 'fa-water', group: 'generation' },
    { key: 'function-calling', label: 'Enable function calling', icon: 'fa-wrench', group: 'generation' },
    { key: 'web-search', label: 'Enable web search', icon: 'fa-globe', group: 'generation' },
    { key: 'tools-profile', label: 'Tools Profile', icon: 'fa-screwdriver-wrench', group: 'generation' },
    { key: 'decision-profile', label: 'Decision Model', icon: 'fa-scale-balanced', group: 'generation' },
    { key: 'sysprompt-state', label: 'Use System Prompt', icon: 'fa-toggle-on', group: 'formatting' },
    { key: 'sysprompt', label: 'System Prompt Name', icon: 'fa-scroll', group: 'formatting' },
    { key: 'instruct-state', label: 'Instruct Mode', icon: 'fa-toggle-on', group: 'formatting' },
    { key: 'instruct', label: 'Instruct Template', icon: 'fa-file-lines', group: 'formatting' },
    { key: 'context', label: 'Context Template', icon: 'fa-file-lines', group: 'formatting' },
    { key: 'tokenizer', label: 'Tokenizer', icon: 'fa-scissors', group: 'formatting' },
    { key: 'reasoning-template', label: 'Reasoning Template', icon: 'fa-brain', group: 'formatting' },
    { key: 'stop-strings', label: 'Custom Stopping Strings', icon: 'fa-hand', group: 'formatting' },
    { key: 'start-reply-with', label: 'Start Reply With', icon: 'fa-quote-left', group: 'formatting' },
    { key: 'regex-preset', label: 'Regex Preset', icon: 'fa-asterisk', group: 'formatting' },
].map(field => ({ ...field, ...PROFILE_SETTINGS[field.key] }));

/** Section titles, in display order */
export const FIELD_GROUPS = [
    { key: 'connection', label: 'Connection' },
    { key: 'generation', label: 'Generation' },
    { key: 'formatting', label: 'Formatting' },
];

/** What a profile does with a setting when it is loaded */
export const getFieldEffect = getSettingEffect;

const fieldsByKey = new Map(SETUP_FIELDS.map(field => [field.key, field]));

/**
 * @param {string} key Field key
 * @returns {SetupField|undefined} The field
 */
export function getField(key) {
    return fieldsByKey.get(key);
}

/**
 * The settings a profile knows in its mode, without the ones its custom connection holds.
 * @param {Record<string, any>} profile Connection profile
 * @returns {SetupField[]} Fields in display order
 */
export function getProfileFields(profile) {
    const atomic = Object.hasOwn(profile, 'custom-connection');
    const mode = getProfileMode(profile);
    return SETUP_FIELDS.filter(field => {
        if (field.generation || !field.modes.includes(mode)) return false;
        return field.key === 'custom-connection' ? atomic : !(atomic && CUSTOM_CONNECTION_KEYS.includes(field.key));
    });
}

/**
 * @param {Record<string, any>} profile Connection profile
 * @returns {Record<string, any>} The settings it sets or clears itself, by field key
 */
export function getSavedValues(profile) {
    const fields = [...getProfileFields(profile).map(({ key }) => [key, profile[key]]), ...Object.entries(profile.values ?? {}).filter(([key]) => getField(key)?.generation)];
    return Object.fromEntries(fields.filter(([key, value]) => getFieldEffect({ [key]: value }, key) !== 'keep'));
}

/**
 * Serializes a value independently of the key order of objects.
 * @param {any} value Any JSON value
 * @returns {string} Text that is equal for equal values
 */
export function toComparable(value) {
    if (Array.isArray(value)) {
        return `[${value.map(toComparable).join(',')}]`;
    }
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${toComparable(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? '';
}

/**
 * Whether two values of a setting mean the same.
 * @param {string} key Field key
 * @param {any} first One value
 * @param {any} second Other value
 * @returns {boolean} Whether they mean the same
 */
export function isSameValue(key, first, second) {
    const normalize = (value) => {
        if (value === undefined || value === null) return '';
        if (key === 'stop-strings' && value === '[]') return '';
        if (key === 'prompt-post-processing' && value === 'none') return '';
        return typeof value === 'object' ? toComparable(value) : String(value);
    };
    return normalize(first) === normalize(second);
}

/**
 * Where the live setup differs from the profile it was loaded from. Settings the profile leaves alone never differ.
 * @param {Record<string, any>} profile Connection profile
 * @param {Record<string, any>} live Current values by field key
 * @returns {{key: string, saved: any, live: any}[]} Changed settings in display order
 */
export function getLiveChanges(profile, live) {
    return getProfileFields(profile)
        // The current decision model is unknown while Decision Models is switched off
        .filter(({ key }) => key !== 'decision-profile' || live[key] !== undefined)
        .filter(({ key }) => getFieldEffect(profile, key) !== 'keep' && !isSameValue(key, profile[key], live[key]))
        .map(({ key }) => ({ key, saved: profile[key], live: live[key] }));
}

/**
 * Compares two setups setting by setting.
 * @param {Record<string, any>} first Values by field key
 * @param {Record<string, any>} second Values by field key
 * @returns {{key: string, first: any, second: any, different: boolean}[]} Settings at least one of them has
 */
export function compareSetups(first, second) {
    return SETUP_FIELDS
        .filter(({ key }) => first[key] !== undefined || second[key] !== undefined)
        .map(({ key }) => ({ key, first: first[key], second: second[key], different: !isSameValue(key, first[key], second[key]) || (first[key] === undefined) !== (second[key] === undefined) }));
}

/**
 * Whether a profile matches a search. Looks at the name, API, model, preset and description.
 * @param {Record<string, any>} profile Connection profile
 * @param {string} query Search text
 * @returns {boolean} Whether every word of the search is found
 */
export function matchesSearch(profile, query) {
    const text = [profile.name, profile.api, profile.model, profile.preset, profile.description, profile['custom-connection']?.provider?.label, profile['custom-connection']?.settings?.custom_model]
        .filter(value => typeof value === 'string').join(' ').toLowerCase();
    return query.toLowerCase().split(/\s+/).filter(Boolean).every(word => text.includes(word));
}

/**
 * Finds the profiles that share a value with this one, for the settings people usually want to share.
 * @param {Record<string, any>} profile Connection profile
 * @param {Record<string, any>[]} profiles All profiles
 * @returns {{key: string, value: any, profiles: Record<string, any>[]}[]} Shared settings with the other profiles that have them
 */
export function findSharedValues(profile, profiles) {
    return ['api-url', 'preset', 'instruct', 'context', 'sysprompt', 'regex-preset']
        .filter(key => getFieldEffect(profile, key) === 'set')
        .map(key => ({
            key,
            value: profile[key],
            profiles: profiles.filter(other => other.id !== profile.id && getFieldEffect(other, key) === 'set' && isSameValue(key, other[key], profile[key])
                // A preset of the same name is another preset when the mode differs
                && (key !== 'preset' || other.mode === profile.mode)),
        }))
        .filter(shared => shared.profiles.length > 0);
}
