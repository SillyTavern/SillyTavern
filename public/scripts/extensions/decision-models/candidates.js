import { findProfileExact, isCompletionProfile, resolveProfileDescription } from '../../connection-profiles/model.js';

/**
 * Turns a set of connection profiles, or classes of them, into one question, and the answer back into exactly one of the offered profiles.
 * This module has no side effects. It selects nothing and sends nothing.
 */

export const DEFAULT_SELECTION_INSTRUCTION = 'Choose the connection that fits the next reply best. Go by the description of each option.';

/**
 * @typedef {object} CandidateInput
 * @property {string} profileId Id or exact name of a completion profile
 * @property {string} [description] Description for this call only. Wins over every other one.
 * @property {string} [routeDescription] Description of the route. Wins over the one saved in the profile.
 */

/**
 * @typedef {object} ResolvedCandidate
 * @property {string} profileId Id of the profile, or the given text if there is none
 * @property {string} name Name of the profile
 * @property {boolean} eligible Whether the profile can be offered
 * @property {string} [reason] Why it cannot: `missing`, `kind`, `unsupported`, `twice`, `description_missing`, or the text of the caller
 * @property {string} description Description that applies
 * @property {'call'|'route'|'profile'|'none'} descriptionSource Where the description comes from
 */

/**
 * @typedef {object} SelectionOption
 * @property {string} id Id of the option
 * @property {string} label Name the model sees
 * @property {string} description When to choose it
 * @property {string} profileId Profile this option leads to
 * @property {string|null} classId Class this option stands for
 */

/**
 * Finds the profiles and decides which of them can be offered.
 * Whether a profile can be used is checked here. A description or a model never overrides it.
 * @param {(string|CandidateInput)[]} candidates Candidates
 * @param {any[]} profiles All saved profiles
 * @param {object} options Options
 * @param {(profile: any) => boolean} options.isSupported Whether a completion profile can be used without selecting it
 * @param {(profile: any) => string|null|undefined} [options.getExclusion] Further requirements. Returns why a profile cannot be used, or nothing if it can.
 * @param {boolean} [options.needsDescription=true] Whether a profile without a description cannot be offered
 * @returns {ResolvedCandidate[]} One result per candidate, in the same order
 */
export function resolveCandidates(candidates, profiles, { isSupported, getExclusion, needsDescription = true }) {
    const seen = new Set();
    return candidates.map(candidate => {
        const input = typeof candidate === 'string' ? { profileId: candidate } : candidate ?? {};
        const profile = findProfileExact(profiles, input.profileId);
        if (!profile) {
            return { profileId: String(input.profileId ?? ''), name: '', eligible: false, reason: 'missing', description: '', descriptionSource: 'none' };
        }
        const description = resolveProfileDescription(profile, { call: input.description, route: input.routeDescription });
        let reason = null;
        if (seen.has(profile.id)) reason = 'twice';
        else if (!isCompletionProfile(profile)) reason = 'kind';
        else if (!isSupported(profile)) reason = 'unsupported';
        else if (needsDescription && !description.text) reason = 'description_missing';
        else reason = getExclusion?.(profile) || null;
        seen.add(profile.id);
        return { profileId: profile.id, name: profile.name ?? '', eligible: !reason, ...(reason ? { reason } : {}), description: description.text, descriptionSource: description.source };
    });
}

/**
 * Builds what the model can choose from. Without classes, that is every eligible profile.
 * With classes, it is every class that has an eligible profile, and the first of them in the order of the class is used.
 * @param {ResolvedCandidate[]} candidates Resolved candidates
 * @param {import('../../connection-profiles/model.js').RouteClass[]} [classes] Classes
 * @returns {SelectionOption[]} Options
 */
export function buildSelectionOptions(candidates, classes = []) {
    const eligible = new Map(candidates.filter(x => x.eligible).map(x => [x.profileId, x]));
    if (classes.length === 0) {
        return [...eligible.values()].map(x => ({ id: x.profileId, label: x.name, description: x.description, profileId: x.profileId, classId: null }));
    }
    return classes
        .map(x => ({ id: x.id, label: x.name || x.id, description: x.description, profileId: x.profileIds.find(id => eligible.has(id)), classId: x.id }))
        .filter(x => x.profileId);
}
