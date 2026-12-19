import { getProfiles } from '../connection-profiles/store.js';
import { ConnectionManagerRequestService } from '../extensions/shared.js';
import { buildSelectionOptions, DEFAULT_SELECTION_INSTRUCTION, resolveCandidates } from './candidates.js';
import { DecisionError, normalizeState } from './contract.js';
import { evaluateDecisions } from './service.js';

/**
 * @typedef {object} ProfileSelectionRequest
 * @property {string|object} state What the choice depends on, such as recent messages
 * @property {(string|import('./candidates.js').CandidateInput)[]} candidates Profiles to choose from, by id or exact name. Only these can be returned.
 * @property {import('../connection-profiles/model.js').RouteClass[]} [classes] Choose a class instead. The first usable profile of the class is returned.
 * @property {string} [instruction] What to decide
 * @property {string} [decisionProfileId] Connection that decides. Default: the default decision profile.
 * @property {(profile: any) => string|null|undefined} [getExclusion] Your own requirements. Return why a profile cannot be used, or nothing if it can.
 * @property {AbortSignal} [signal] Signal to cancel
 * @property {number} [timeout] Time limit in milliseconds
 * @property {object} [scope] See `evaluateDecisions`
 * @property {string} [consumer] Name for the diagnostics
 */

/**
 * @typedef {object} ProfileSelection
 * @property {'selected'|'unresolved'|'no_candidates'} status Whether there is a profile
 * @property {string|null} profileId Selected profile, always one of the eligible candidates
 * @property {string|null} classId Selected class
 * @property {'decision'|'only_option'|null} reason How it was selected. A single option is returned without asking.
 * @property {import('./candidates.js').ResolvedCandidate[]} candidates What became of each candidate, and which description was used
 * @property {import('./service.js').DecisionResult|null} decision Result of the decision, or null if nothing was asked
 */

/**
 * Lets a decision model choose one of several connection profiles.
 * This only returns the choice. It does not select a profile, change a setting or write anything.
 * @param {ProfileSelectionRequest} request What to choose from
 * @returns {Promise<ProfileSelection>} Selection
 * @throws {DecisionError} With the code `invalid_request`, if the request is not valid
 */
export async function selectConnectionProfile({ state, candidates, classes = [], instruction, decisionProfileId, getExclusion, signal, timeout, scope, consumer = '' }) {
    if (!Array.isArray(candidates) || candidates.length === 0) {
        throw new DecisionError('invalid_request', 'There are no candidates to choose from.');
    }
    const checkedState = normalizeState(state);
    const resolved = resolveCandidates(candidates, getProfiles(), {
        isSupported: profile => ConnectionManagerRequestService.isProfileSupported(profile),
        getExclusion,
        needsDescription: classes.length === 0,
    });
    const options = buildSelectionOptions(resolved, classes);

    /** @type {ProfileSelection} */
    const result = { status: 'no_candidates', profileId: null, classId: null, reason: null, candidates: resolved, decision: null };
    if (options.length === 0) return result;

    const select = (option, reason) => Object.assign(result, { status: 'selected', profileId: option.profileId, classId: option.classId, reason });
    if (options.length === 1) return select(options[0], 'only_option');

    result.decision = await evaluateDecisions({
        profileId: decisionProfileId,
        state: checkedState,
        questions: { connection: { type: 'choice', instruction: instruction?.trim() || DEFAULT_SELECTION_INSTRUCTION, options: options.map(({ id, label, description }) => ({ id, label, description })) } },
        signal,
        timeout,
        scope,
        consumer: consumer || 'profile-selection',
    });
    const answer = result.decision.answers.connection;
    const chosen = answer.status === 'ok' ? options.find(x => x.id === answer.value) : null;
    return chosen ? select(chosen, 'decision') : Object.assign(result, { status: 'unresolved' });
}
