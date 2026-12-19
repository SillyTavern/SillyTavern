/**
 * What a saved Connection Profile is: its kind, its description, and what makes it valid.
 * This module has no imports and no side effects. The saved list and its events are in `store.js`.
 *
 * Profiles saved by older versions have no `kind` and no `description`. They are completion profiles and stay unchanged.
 */

export const PROFILE_KINDS = Object.freeze({
    /** Writes text. The only kind that can be selected as the active connection. */
    COMPLETION: 'completion',
    /** Answers structured questions, and nothing else */
    DECISION: 'decision',
    /** Picks one of several completion profiles for each reply */
    ADAPTIVE: 'adaptive',
});

export const DECISION_PROTOCOLS = Object.freeze({
    /** POST of a state and named questions, as documented for System One */
    SYSTEM_ONE: 'systemone',
    /** Decisions API of OpenAI (https://developers.openai.com/api/docs/guides/decisions) */
    OPENAI: 'openai',
    /** Model that the SillyTavern server downloads and runs. It has no address and no key. */
    LOCAL: 'local',
});

/** Address for protocols that belong to one provider. A profile can set another one. */
const DEFAULT_DECISION_URLS = Object.freeze({ [DECISION_PROTOCOLS.OPENAI]: 'https://api.openai.com/v1/decisions' });

/**
 * @typedef {'completion'|'decision'|'adaptive'} ProfileKind
 * @typedef {import('../extensions/connection-manager/index.js').ConnectionProfile} CompletionProfile
 */

/**
 * @typedef {object} ProfileBase
 * @property {string} id Stable id. A renamed profile keeps it, a copy gets a new one.
 * @property {string} name Unique name
 * @property {string} [description] When to use this connection. Written by the user, shown to a decision model that picks between profiles. It proves nothing about what the connection can do.
 */

/**
 * @typedef {object} DecisionProfileFields
 * @property {'decision'} kind Kind
 * @property {string} protocol One of `DECISION_PROTOCOLS`
 * @property {string} url Full address of the decision route. It decides which saved key is used. Empty for the local model.
 * @property {string} model Model name
 * @property {string} [secret-id] Id of one of the saved keys. Default: the active one. The key itself is never in a profile.
 * @property {{requestTokens?: number, questionTokens?: number, questions?: number, concurrent?: number}} [limits] Limits of this server, where they differ from the protocol's
 * @typedef {ProfileBase & DecisionProfileFields} DecisionProfile
 */

/**
 * @typedef {object} RouteCandidate One connection a route may use
 * @property {string} profileId Id of a completion profile
 * @property {string} [description] Replaces the description of the profile within this route
 */

/**
 * @typedef {object} RouteClass A named group of candidates
 * @property {string} id Id within the route
 * @property {string} name Name the model sees
 * @property {string} description When to choose this class
 * @property {string[]} profileIds Candidates in the order in which they are tried
 */

/**
 * @typedef {object} AdaptiveProfileFields
 * @property {'adaptive'} kind Kind
 * @property {string} decisionProfileId Profile that decides. Empty: the default decision profile.
 * @property {string} routingInstruction What to decide. Empty: the built-in instruction.
 * @property {RouteCandidate[]} candidates Connections that may be used
 * @property {RouteClass[]} classes If there are any, the model picks a class and the order within the class picks the connection
 * @property {string} fallbackProfileId Used when there is no valid decision. Empty: stop with an error.
 * @typedef {ProfileBase & AdaptiveProfileFields} AdaptiveProfile
 */

/**
 * @typedef {object} ProfileIssue
 * @property {string} code Stable code
 * @property {string} message Text for people
 * @property {string} [profileId] Profile the issue is about
 */

/**
 * @param {any} profile Saved profile
 * @returns {ProfileKind|'unknown'} Kind. A kind of a newer version is unknown, and must not be used as a completion profile.
 */
export function getProfileKind(profile) {
    const kind = profile?.kind;
    if (kind === undefined || kind === null || kind === '') return PROFILE_KINDS.COMPLETION;
    return Object.values(PROFILE_KINDS).includes(kind) ? kind : 'unknown';
}

/**
 * @param {any} profile Saved profile
 * @returns {boolean} True if the profile can write text and can be the active connection
 */
export function isCompletionProfile(profile) {
    return !!profile && getProfileKind(profile) === PROFILE_KINDS.COMPLETION;
}

/**
 * @param {any} profile Saved profile
 * @returns {string} Trimmed description, or an empty text
 */
export function getProfileDescription(profile) {
    return typeof profile?.description === 'string' ? profile.description.trim() : '';
}

/**
 * Finds the description that applies, and where it comes from.
 * @param {any} profile Saved profile
 * @param {{call?: string, route?: string}} [overrides] Descriptions given for one call, or by a route. Empty ones do not count.
 * @returns {{text: string, source: 'call'|'route'|'profile'|'none'}} Description
 */
export function resolveProfileDescription(profile, { call = '', route = '' } = {}) {
    if (call?.trim()) return { text: call.trim(), source: 'call' };
    if (route?.trim()) return { text: route.trim(), source: 'route' };
    const text = getProfileDescription(profile);
    return { text, source: text ? 'profile' : 'none' };
}

/**
 * Finds a profile by id or exact name. Never guesses: a text that comes from a model must not match something similar.
 * @template {{id: string, name?: string}} T
 * @param {T[]} profiles Saved profiles
 * @param {string} value Id or name
 * @returns {T|null} Profile, or null if there is none or the name is not unique
 */
export function findProfileExact(profiles, value) {
    if (!value) return null;
    const byId = profiles.find(x => x.id === value);
    if (byId) return byId;
    const byName = profiles.filter(x => x.name === value);
    return byName.length === 1 ? byName[0] : null;
}

/**
 * @param {any} value Value to check
 * @returns {string} Text, or an empty one
 */
const readText = value => typeof value === 'string' ? value.trim() : '';

/**
 * @param {string} value Address
 * @returns {boolean} True for a full http or https address without a user name, password or fragment
 */
function isRequestUrl(value) {
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash;
    } catch {
        return false;
    }
}

/**
 * Brings the fields of a decision or adaptive profile into their saved form. Fields of other versions are kept.
 * @param {any} profile Profile to normalize
 * @returns {any} Normalized copy
 */
export function normalizeProfile(profile) {
    const result = { ...structuredClone(profile), name: readText(profile?.name) };
    if (profile?.description !== undefined) result.description = readText(profile.description);

    switch (getProfileKind(profile)) {
        case PROFILE_KINDS.DECISION: {
            result.protocol = readText(profile.protocol) || DECISION_PROTOCOLS.SYSTEM_ONE;
            result.url = result.protocol === DECISION_PROTOCOLS.LOCAL ? '' : readText(profile.url) || DEFAULT_DECISION_URLS[result.protocol] || '';
            result.model = readText(profile.model);
            if (readText(profile['secret-id'])) result['secret-id'] = readText(profile['secret-id']);
            else delete result['secret-id'];
            const limits = Object.entries(profile.limits ?? {}).filter(([key, value]) => ['requestTokens', 'questionTokens', 'questions', 'concurrent'].includes(key) && Number.isInteger(value) && value > 0);
            if (limits.length) result.limits = Object.fromEntries(limits);
            else delete result.limits;
            break;
        }
        case PROFILE_KINDS.ADAPTIVE:
            result.decisionProfileId = readText(profile.decisionProfileId);
            result.routingInstruction = readText(profile.routingInstruction);
            result.fallbackProfileId = readText(profile.fallbackProfileId);
            result.candidates = (Array.isArray(profile.candidates) ? profile.candidates : [])
                .map(x => typeof x === 'string' ? { profileId: x } : x)
                .map(x => ({ ...x, profileId: readText(x?.profileId), description: readText(x?.description) }));
            result.classes = (Array.isArray(profile.classes) ? profile.classes : [])
                .map(x => ({ ...x, id: readText(x?.id), name: readText(x?.name) || readText(x?.id), description: readText(x?.description), profileIds: (Array.isArray(x?.profileIds) ? x.profileIds : []).map(readText) }));
            break;
    }
    return result;
}

/**
 * Checks a profile and everything it refers to. Run it before saving, after importing, and again before use: a referenced profile can be deleted at any time.
 * @param {any} profile Normalized profile
 * @param {any[]} profiles All saved profiles
 * @returns {ProfileIssue[]} What is wrong. Empty if the profile can be used.
 */
export function validateProfile(profile, profiles) {
    /** @type {ProfileIssue[]} */
    const issues = [];
    const add = (code, message, profileId) => issues.push({ code, message, ...(profileId ? { profileId } : {}) });

    if (!profile?.name) add('name_missing', 'The profile has no name.');
    if (profiles.some(x => x.id !== profile.id && x.name === profile.name)) add('name_taken', 'A profile with the same name already exists.');

    switch (getProfileKind(profile)) {
        case PROFILE_KINDS.COMPLETION: {
            const check = (id, what, kinds) => {
                const target = profiles.find(x => x.id === id);
                if (!target) add('profile_missing', `${what} does not exist.`, id);
                else if (!kinds.includes(getProfileKind(target))) add('profile_kind', `"${target.name}" cannot be used as a part of another profile.`, id);
            };
            if (profile.connectionProfileId) check(profile.connectionProfileId, 'The profile with the shared connection', [PROFILE_KINDS.COMPLETION]);
            for (const { profileId } of Array.isArray(profile.stack) ? profile.stack : []) {
                check(profileId, 'A profile of the stack', [PROFILE_KINDS.COMPLETION, PROFILE_KINDS.ADAPTIVE]);
            }
            break;
        }
        case PROFILE_KINDS.DECISION:
            if (!Object.values(DECISION_PROTOCOLS).includes(profile.protocol)) add('protocol_unknown', `The protocol "${profile.protocol}" is not known.`);
            if (profile.protocol !== DECISION_PROTOCOLS.LOCAL && !isRequestUrl(profile.url)) add('url_invalid', 'The address must be a full http or https address.');
            if (!profile.model) add('model_missing', 'The profile has no model.');
            break;
        case PROFILE_KINDS.ADAPTIVE: {
            const checkWriter = (id, what) => {
                const target = profiles.find(x => x.id === id);
                if (!target) add('profile_missing', `${what} does not exist.`, id);
                else if (!isCompletionProfile(target)) add('profile_kind', `${what} "${target.name}" cannot write text.`, id);
            };
            const ids = profile.candidates.map(x => x.profileId);
            if (ids.length === 0) add('candidates_missing', 'The route has no connections to choose from.');
            if (new Set(ids).size !== ids.length) add('candidate_twice', 'The route has a connection twice.');
            ids.forEach(id => checkWriter(id, 'A connection of the route'));
            if (profile.fallbackProfileId) checkWriter(profile.fallbackProfileId, 'The fallback connection');
            if (profile.decisionProfileId) {
                const target = profiles.find(x => x.id === profile.decisionProfileId);
                if (!target) add('profile_missing', 'The decision profile does not exist.', profile.decisionProfileId);
                else if (![PROFILE_KINDS.DECISION, PROFILE_KINDS.COMPLETION].includes(/** @type {any} */ (getProfileKind(target)))) add('profile_kind', `"${target.name}" cannot decide.`, target.id);
            }
            const classIds = profile.classes.map(x => x.id);
            if (classIds.some(x => !x)) add('class_id', 'A class has no id.');
            if (new Set(classIds).size !== classIds.length) add('class_twice', 'The route has two classes with the same id.');
            for (const routeClass of profile.classes) {
                if (!routeClass.description) add('class_description', `The class "${routeClass.name}" has no description.`);
                if (routeClass.profileIds.length === 0) add('class_empty', `The class "${routeClass.name}" has no connections.`);
                if (routeClass.profileIds.some(id => !ids.includes(id))) add('class_member', `The class "${routeClass.name}" uses a connection that the route does not list.`);
            }
            // With classes, the descriptions of the classes are what the model chooses from.
            if (profile.classes.length === 0) {
                for (const candidate of profile.candidates) {
                    const target = profiles.find(x => x.id === candidate.profileId);
                    if (target && !resolveProfileDescription(target, { route: candidate.description }).text) {
                        add('description_missing', `"${target.name}" has no description. The decision model needs one to choose.`, target.id);
                    }
                }
            }
            break;
        }
        default:
            add('kind_unknown', `The profile kind "${profile.kind}" is not known. It may come from a newer version.`);
    }
    return issues;
}

/**
 * Removes references to keys, and request headers, because people put keys there.
 * @param {any} profile Profile
 * @returns {any} Copy without them
 */
function withoutCredentials(profile) {
    const copy = structuredClone(profile);
    delete copy['secret-id'];

    if (typeof copy['additional-parameters'] === 'string' && copy['additional-parameters'].trim()) {
        try {
            const parameters = JSON.parse(copy['additional-parameters']);
            delete parameters.include_headers;
            copy['additional-parameters'] = JSON.stringify(parameters);
        } catch {
            delete copy['additional-parameters'];
        }
    }

    const custom = copy['custom-connection'];
    if (custom?.settings) {
        custom.settings.custom_include_headers = '';
        // Unbound, so that the connection asks for a key instead of silently using another one.
        if (custom.auth?.mode !== 'none') custom.credential = { mode: 'unbound' };
    }
    return copy;
}

/**
 * @typedef {object} ProfileExport
 * @property {'sillytavern-connection-profiles'} type File type
 * @property {1} version File version
 * @property {any[]} profiles Profiles without credentials
 */

/**
 * @param {any[]} profiles Profiles to export
 * @returns {ProfileExport} Content of an export file
 */
export function exportProfiles(profiles) {
    return {
        type: 'sillytavern-connection-profiles',
        version: 1,
        profiles: profiles.map(withoutCredentials),
    };
}

/**
 * Prepares imported profiles. Every profile gets a new id, and references within the file follow it.
 * References to profiles outside of the file only stay if the same id exists here. They are never matched by name.
 * Adaptive profiles in a stack are imported as off: otherwise the next reply would send the chat to a decision model without the user having asked for it.
 * @param {any} data Content of an export file
 * @param {any[]} existing Saved profiles
 * @param {{createId: () => string, getUniqueName: (name: string, taken: string[]) => string}} tools Helpers of the page
 * @returns {{profiles: any[], issues: {profile: string, issues: ProfileIssue[]}[]}} Profiles to save, and what the user still has to repair
 */
export function importProfiles(data, existing, { createId, getUniqueName }) {
    if (data?.type !== 'sillytavern-connection-profiles' || data.version !== 1 || !Array.isArray(data.profiles)) {
        throw new Error('This is not an export of connection profiles.');
    }
    const ids = new Map(data.profiles.map(x => [x?.id, createId()]));
    const resolve = id => ids.get(id) ?? id;
    const taken = existing.map(x => x.name);

    const profiles = data.profiles.map(source => {
        if (!source || typeof source !== 'object' || Array.isArray(source)) {
            throw new Error('The export contains an entry that is not a profile.');
        }
        const profile = normalizeProfile({ ...source, id: ids.get(source.id) });
        profile.name = getUniqueName(profile.name || 'Imported profile', taken);
        taken.push(profile.name);
        if (profile['decision-profile']) {
            const id = resolve(profile['decision-profile']);
            // The decision model of somebody else would be reported as missing at every switch.
            if ([...ids.values(), ...existing.map(x => x.id)].includes(id)) profile['decision-profile'] = id;
            else delete profile['decision-profile'];
        }
        if (getProfileKind(profile) === PROFILE_KINDS.ADAPTIVE) {
            profile.decisionProfileId = resolve(profile.decisionProfileId);
            profile.fallbackProfileId = resolve(profile.fallbackProfileId);
            profile.candidates.forEach(x => { x.profileId = resolve(x.profileId); });
            profile.classes.forEach(x => { x.profileIds = x.profileIds.map(resolve); });
        }
        if (profile.connectionProfileId) profile.connectionProfileId = resolve(profile.connectionProfileId);
        if (Array.isArray(profile.onlyFor)) profile.onlyFor = profile.onlyFor.map(resolve);
        if (Array.isArray(profile.stack)) profile.stack = profile.stack.map(x => ({ ...x, profileId: resolve(x?.profileId) }));
        return profile;
    });

    const all = [...existing, ...profiles];
    const isAdaptive = id => getProfileKind(all.find(x => x.id === id)) === PROFILE_KINDS.ADAPTIVE;
    profiles.filter(x => Array.isArray(x.stack)).flatMap(x => x.stack).filter(x => isAdaptive(x.profileId)).forEach(x => { x.enabled = false; });
    return { profiles, issues: profiles.map(x => ({ profile: x.name, issues: validateProfile(x, all) })).filter(x => x.issues.length) };
}

/**
 * @typedef {object} ProfileMetadata What other parts and extensions may know about a profile
 * @property {string} id Stable id
 * @property {string} name Name
 * @property {ProfileKind|'unknown'} kind Kind
 * @property {string} description Description of the user
 * @property {string|null} api API, for a completion profile
 * @property {string|null} protocol Protocol, for a decision profile
 * @property {string|null} model Model
 * @property {boolean} canWrite Whether it can write text
 * @property {boolean} canDecide Whether it can answer decisions
 * @property {ProfileIssue[]} issues What has to be repaired before it can be used
 */

/**
 * @param {any} profile Saved profile
 * @param {any[]} profiles All saved profiles
 * @param {(profile: any) => boolean} isRequestSupported Whether a completion profile can be used without selecting it
 * @returns {ProfileMetadata} Metadata without addresses, keys and references to them
 */
export function getProfileMetadata(profile, profiles, isRequestSupported) {
    const kind = getProfileKind(profile);
    const issues = validateProfile(normalizeProfile(profile), profiles);
    const isCompletion = kind === PROFILE_KINDS.COMPLETION;
    return {
        id: profile.id,
        name: profile.name ?? '',
        kind,
        description: getProfileDescription(profile),
        api: isCompletion ? profile.api ?? null : null,
        protocol: kind === PROFILE_KINDS.DECISION ? profile.protocol ?? null : null,
        model: kind === PROFILE_KINDS.ADAPTIVE ? null : profile.model ?? null,
        canWrite: isCompletion,
        canDecide: isCompletion ? isRequestSupported(profile) : kind === PROFILE_KINDS.DECISION && issues.length === 0,
        issues,
    };
}
