import { PROFILE_SETTINGS, resolveComposition } from '../../../connection-profiles/composition.js';
import { getFieldEffect, getProfileFields, isSameValue, toComparable } from './fields.js';

/**
 * Finds profiles that could share something. This only makes suggestions: it changes nothing, asks no
 * model and sends nothing. When two profiles might behave differently, they stay separate.
 */

/** Settings that decide where a request goes and with which key. All of them have to match. */
const CONNECTION_IDENTITY = ['api', 'api-url', 'secret-id', 'proxy', 'openrouter-providers', 'additional-parameters'];

/** A variant differs in no more settings than this */
const MAX_VARIANT_DIFFERENCES = 3;

/**
 * @typedef {object} ConnectionSuggestion
 * @property {'connection'} type Several profiles could use one saved connection
 * @property {string} id Identifies the suggestion as long as its members stay the same
 * @property {string[]} members Ids of the profiles with exactly the same connection
 * @property {{id: string, because: string[]}[]} separate Profiles with the same server that stay separate, with the settings that differ
 */

/**
 * @typedef {object} VariantSuggestion
 * @property {'variant'} type Some profiles are another one with a few changes
 * @property {string} id Identifies the suggestion as long as its members stay the same
 * @property {string} base Id of the profile the others are compared with
 * @property {{id: string, differences: string[]}[]} variants Profiles with the settings in which they differ
 */

/**
 * What a profile says about its connection. A custom connection is one unit, only its model is free.
 * @param {Record<string, any>} profile Connection profile
 * @returns {Record<string, any>|null} Values by field key, or null if the profile does not choose a connection
 */
function getConnectionIdentity(profile) {
    const identity = Object.fromEntries(CONNECTION_IDENTITY.map(key => [key, toDefinite(profile, key)]));
    if (Object.hasOwn(profile, 'custom-connection')) {
        if (getFieldEffect(profile, 'custom-connection') !== 'set') return null;
        const connection = structuredClone(profile['custom-connection']);
        delete connection.models;
        delete connection.settings?.custom_model;
        return { ...identity, 'custom-connection': connection };
    }
    if (getFieldEffect(profile, 'api') !== 'set') return null;
    return identity;
}

/**
 * Keeping a setting and clearing it are different, although both may look empty.
 * @param {Record<string, any>} profile Connection profile
 * @param {string} key Field key
 * @returns {string} The value together with its effect
 */
function toDefinite(profile, key) {
    const effect = getFieldEffect(profile, key);
    return effect === 'set' ? `set:${toComparable(profile[key])}` : effect;
}

/**
 * @param {Record<string, any>} first Connection identity
 * @param {Record<string, any>} second Connection identity
 * @returns {string[]} Keys in which they differ
 */
function getDifferentKeys(first, second) {
    return [...new Set([...Object.keys(first), ...Object.keys(second)])].filter(key => !isSameValue(key, first[key], second[key]));
}

/**
 * The server a profile talks to, for telling which profiles look alike.
 * @param {Record<string, any>} identity Connection identity
 * @returns {string} Comparable text
 */
function getServer(identity) {
    const custom = identity['custom-connection'];
    return custom ? `custom ${custom.settings?.custom_url ?? ''}` : `${identity.api} ${identity['api-url']}`;
}

/**
 * Groups the profiles that use exactly the same connection.
 * @param {Record<string, any>[]} profiles Connection profiles
 * @returns {ConnectionSuggestion[]} Groups of at least two profiles, largest first
 */
export function findConnectionGroups(profiles) {
    const known = profiles.map(profile => ({ profile, identity: getConnectionIdentity(profile) })).filter(x => x.identity);
    /** @type {(typeof known)[]} */
    const groups = [];
    for (const entry of known) {
        const group = groups.find(([first]) => first.profile.mode === entry.profile.mode && getDifferentKeys(first.identity, entry.identity).length === 0);
        if (group) group.push(entry);
        else groups.push([entry]);
    }
    return groups.filter(group => group.length > 1).sort((a, b) => b.length - a.length).map(group => {
        const members = group.map(x => x.profile.id);
        const [{ identity, profile: { mode } }] = group;
        const separate = known
            .filter(x => !group.includes(x) && x.profile.mode === mode && getServer(x.identity) === getServer(identity))
            .map(x => ({ id: x.profile.id, because: getDifferentKeys(identity, x.identity) }));
        return { type: 'connection', id: createSuggestionId('connection', members), members, separate };
    });
}

/**
 * Finds profiles that are nearly the same as another one. The differences could become partial profiles.
 * @param {Record<string, any>[]} profiles Connection profiles
 * @returns {VariantSuggestion[]} Suggestions; a profile is part of only one
 */
export function findVariants(profiles) {
    // Without a connection there is nothing to be a variant of. That is a partial profile already.
    const regular = profiles.filter(profile => !profile.kind || profile.kind === 'completion')
        .map(profile => profile.connectionProfileId ? withOwnConnection(profiles, profile) : profile)
        .filter(getConnectionIdentity)
        .map(profile => ({ id: profile.id, mode: profile.mode, settings: getDefiniteSettings(profile) }));
    const neighbors = new Map(regular.map(profile => [profile.id, regular
        .filter(other => other !== profile && other.mode === profile.mode)
        .map(other => ({ id: other.id, differences: getFewDifferences(profile.settings, other.settings) }))
        // Another server or key is another connection, not a variant
        .filter(({ differences }) => differences && !differences.some(key => key === 'custom-connection' || CONNECTION_IDENTITY.includes(key)))]));

    /** @type {VariantSuggestion[]} */
    const suggestions = [];
    const used = new Set();
    const byNumberOfNeighbors = [...neighbors].sort((a, b) => b[1].length - a[1].length);
    for (const [base, near] of byNumberOfNeighbors) {
        const variants = near.filter(({ id }) => !used.has(id));
        if (used.has(base) || !variants.length) continue;
        [base, ...variants.map(x => x.id)].forEach(id => used.add(id));
        suggestions.push({ type: 'variant', id: createSuggestionId('variant', [base, ...variants.map(x => x.id)]), base, variants });
    }
    return suggestions;
}

/**
 * @param {Record<string, any>[]} profiles Connection profiles
 * @param {Record<string, any>} profile Profile with a shared connection
 * @returns {Record<string, any>} How it would look with its own copy of that connection
 */
function withOwnConnection(profiles, profile) {
    const alone = profiles.map(x => x === profile ? { ...x, stack: [] } : x);
    return { ...resolveComposition({ profiles: alone, profileId: profile.id }).profile, id: profile.id };
}

/**
 * @param {Record<string, any>} profile Connection profile
 * @returns {Map<string, string>} Comparable value of every setting the profile does not leave alone
 */
function getDefiniteSettings(profile) {
    const generation = Object.entries(profile.values ?? {}).filter(([key]) => PROFILE_SETTINGS[key]?.generation);
    return new Map([
        ...getProfileFields(profile).filter(({ key }) => getFieldEffect(profile, key) !== 'keep').map(({ key }) => /** @type {[string, string]} */ ([key, toDefinite(profile, key)])),
        ...generation.map(([key, value]) => /** @type {[string, string]} */ ([key, `set:${toComparable(value)}`])),
    ]);
}

/**
 * @param {Map<string, string>} first Comparable settings
 * @param {Map<string, string>} second Comparable settings
 * @returns {string[]|null} Keys in which they differ, or null if there are too many
 */
function getFewDifferences(first, second) {
    const differences = [];
    for (const key of new Set([...first.keys(), ...second.keys()])) {
        if (first.get(key) === second.get(key)) continue;
        if (differences.push(key) > MAX_VARIANT_DIFFERENCES) return null;
    }
    return differences;
}

/**
 * @param {string} type Type of the suggestion
 * @param {string[]} members Profile ids
 * @returns {string} Id that stays the same for the same members
 */
function createSuggestionId(type, members) {
    return `${type}:${[...members].sort().join(',')}`;
}

/**
 * @param {Record<string, any>[]} profiles Connection profiles
 * @param {string[]} dismissed Ids of suggestions the user does not want to see again
 * @returns {(ConnectionSuggestion|VariantSuggestion)[]} Suggestions to show
 */
export function findSuggestions(profiles, dismissed = []) {
    return [...findConnectionGroups(profiles), ...findVariants(profiles)].filter(({ id }) => !dismissed.includes(id));
}
