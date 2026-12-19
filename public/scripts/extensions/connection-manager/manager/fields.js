/**
 * What a setup consists of, how its values are compared, and how they are shown.
 * No imports and no side effects.
 */

/**
 * @typedef {object} SetupField
 * @property {string} key Name of the value. For settings a profile can save, this is the key in the profile.
 * @property {string} label English label, also the translation key
 * @property {string} icon Font Awesome icon
 * @property {'connection'|'generation'|'formatting'} group Section the field is shown in
 * @property {string[]} modes Profile modes that know this field, 'cc' and/or 'tc'
 * @property {boolean} [canClear] Whether an empty value has an effect of its own
 * @property {boolean} [generation] Generation setting that profiles do not save; it comes from the settings preset
 */

/** @type {SetupField[]} */
export const SETUP_FIELDS = [
    { key: 'api', label: 'API', icon: 'fa-plug', group: 'connection', modes: ['cc', 'tc'] },
    { key: 'custom-connection', label: 'Custom connection', icon: 'fa-server', group: 'connection', modes: ['cc'] },
    { key: 'api-url', label: 'Server URL', icon: 'fa-link', group: 'connection', modes: ['cc', 'tc'] },
    { key: 'model', label: 'Model', icon: 'fa-microchip', group: 'connection', modes: ['cc', 'tc'] },
    { key: 'secret-id', label: 'Secret', icon: 'fa-key', group: 'connection', modes: ['cc', 'tc'] },
    { key: 'proxy', label: 'Proxy Preset', icon: 'fa-route', group: 'connection', modes: ['cc'] },
    { key: 'openrouter-providers', label: 'OpenRouter Providers', icon: 'fa-list-ol', group: 'connection', modes: ['cc'] },
    { key: 'prompt-post-processing', label: 'Prompt Post-Processing', icon: 'fa-shuffle', group: 'connection', modes: ['cc'], canClear: true },
    { key: 'additional-parameters', label: 'Additional Parameters', icon: 'fa-code', group: 'connection', modes: ['cc'], canClear: true },
    { key: 'preset', label: 'Settings Preset', icon: 'fa-sliders', group: 'generation', modes: ['cc', 'tc'] },
    { key: 'reasoning-effort', label: 'Reasoning Effort', icon: 'fa-brain', group: 'generation', modes: ['cc'], generation: true },
    { key: 'temperature', label: 'Temperature', icon: 'fa-temperature-half', group: 'generation', modes: ['cc', 'tc'], generation: true },
    { key: 'response-length', label: 'Response (tokens)', icon: 'fa-align-left', group: 'generation', modes: ['cc', 'tc'], generation: true },
    { key: 'streaming', label: 'Streaming', icon: 'fa-water', group: 'generation', modes: ['cc', 'tc'], generation: true },
    { key: 'function-calling', label: 'Enable function calling', icon: 'fa-wrench', group: 'generation', modes: ['cc'], generation: true },
    { key: 'web-search', label: 'Enable web search', icon: 'fa-globe', group: 'generation', modes: ['cc'], generation: true },
    { key: 'sysprompt-state', label: 'Use System Prompt', icon: 'fa-toggle-on', group: 'formatting', modes: ['tc'] },
    { key: 'sysprompt', label: 'System Prompt Name', icon: 'fa-scroll', group: 'formatting', modes: ['tc'] },
    { key: 'instruct-state', label: 'Instruct Mode', icon: 'fa-toggle-on', group: 'formatting', modes: ['tc'] },
    { key: 'instruct', label: 'Instruct Template', icon: 'fa-file-lines', group: 'formatting', modes: ['tc'] },
    { key: 'context', label: 'Context Template', icon: 'fa-file-lines', group: 'formatting', modes: ['tc'] },
    { key: 'tokenizer', label: 'Tokenizer', icon: 'fa-scissors', group: 'formatting', modes: ['tc'] },
    { key: 'reasoning-template', label: 'Reasoning Template', icon: 'fa-brain', group: 'formatting', modes: ['cc', 'tc'] },
    { key: 'stop-strings', label: 'Custom Stopping Strings', icon: 'fa-hand', group: 'formatting', modes: ['cc', 'tc'], canClear: true },
    { key: 'start-reply-with', label: 'Start Reply With', icon: 'fa-quote-left', group: 'formatting', modes: ['cc', 'tc'], canClear: true },
    { key: 'regex-preset', label: 'Regex Preset', icon: 'fa-asterisk', group: 'formatting', modes: ['cc', 'tc'] },
];

/** Section titles, in display order */
export const FIELD_GROUPS = [
    { key: 'connection', label: 'Connection' },
    { key: 'generation', label: 'Generation' },
    { key: 'formatting', label: 'Formatting' },
];

/** A custom connection saves these as one unit, so they are not separate settings of the profile */
export const CUSTOM_CONNECTION_KEYS = ['api', 'api-url', 'model', 'prompt-post-processing', 'additional-parameters', 'secret-id'];

const fieldsByKey = new Map(SETUP_FIELDS.map(field => [field.key, field]));

/**
 * @param {string} key Field key
 * @returns {SetupField|undefined} The field
 */
export function getField(key) {
    return fieldsByKey.get(key);
}

/**
 * What a profile does with a setting when it is loaded.
 * @param {Record<string, any>} profile Connection profile
 * @param {string} key Field key
 * @returns {'set'|'clear'|'keep'} Sets a value, clears the setting, or keeps whatever was there before
 */
export function getFieldEffect(profile, key) {
    if (key === 'custom-connection') {
        const connection = profile[key];
        return connection && connection.excluded !== true ? 'set' : 'keep';
    }
    const value = profile[key];
    if (value === '' || (key === 'stop-strings' && value === '[]')) {
        return getField(key)?.canClear ? 'clear' : 'keep';
    }
    // Older profiles hold "none" instead of an empty value
    if (key === 'prompt-post-processing' && value === 'none') {
        return 'clear';
    }
    return value ? 'set' : 'keep';
}

/**
 * The settings a profile knows in its mode, without the ones its custom connection holds.
 * @param {Record<string, any>} profile Connection profile
 * @returns {SetupField[]} Fields in display order
 */
export function getProfileFields(profile) {
    const atomic = Object.hasOwn(profile, 'custom-connection');
    const mode = profile.mode === 'tc' ? 'tc' : 'cc';
    return SETUP_FIELDS.filter(field => {
        if (field.generation || !field.modes.includes(mode)) return false;
        return field.key === 'custom-connection' ? atomic : !(atomic && CUSTOM_CONNECTION_KEYS.includes(field.key));
    });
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
