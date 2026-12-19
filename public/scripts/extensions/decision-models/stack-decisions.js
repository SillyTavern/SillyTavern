import { getStackDecisions, resolveComposition } from '../../connection-profiles/composition.js';
import { getLiveLayers } from '../../connection-profiles/composition-store.js';
import { assertUsable } from '../../connection-profiles/resolve.js';
import { getProfileById, getProfiles } from '../../connection-profiles/store.js';
import { extension_settings } from '../../extensions.js';
import { createChangedConnection, getConnectionCapabilities } from '../../generation-connection.js';
import { t } from '../../i18n.js';
import { selectedConnection } from '../../openai.js';
import { getManualLayer, readLiveSetup } from '../connection-manager/manager/live.js';
import { getStackChange } from '../connection-manager/stack-changes.js';
import { DEFAULT_SELECTION_INSTRUCTION } from './candidates.js';
import { DecisionError } from './contract.js';
import { evaluateDecisions } from './service.js';

/**
 * Lets adaptive profiles in the stack of a profile choose which partial profile is used for one reply.
 * The choice only changes that reply. The settings in use, and everything the user changed by hand, stay as they are.
 */

/** The selected profile writes, with what was chosen for its stack. Saved with the message as the reason. */
export const SELECTED_REASON = 'selected';

/** @typedef {ReturnType<typeof getStackDecisions>[number]} StackDecision */

let wasTextCompletionExplained = false;

/**
 * @returns {string|null} Id of the selected profile. Null: none is selected, but something may be on top of the current settings.
 */
function getSelectedId() {
    return extension_settings.connectionManager?.selectedProfile ?? null;
}

/**
 * @returns {boolean} Whether a decision model has to choose something for the selected profile before a reply
 */
export function hasStackDecisions() {
    if (extension_settings.disabledExtensions.includes('connection-manager')) return false;
    return getStackDecisions({ profiles: getProfiles(), profileId: getSelectedId(), live: getLiveLayers() }).length > 0;
}

/**
 * Asks the decision models. Everything for the same decision profile goes into one request.
 * @param {StackDecision[]} decisions What to choose
 * @param {object} options Options
 * @param {object} options.state What the choice is based on
 * @param {Record<string, string>} [options.kept] Earlier choices by path. They are not asked again if they are still offered.
 * @param {AbortSignal} [options.signal] Signal to cancel
 * @returns {Promise<Record<string, string>>} Chosen profile by path. Without a valid answer there is none, and the fallback is used. The user is told about it.
 */
export async function decideStack(decisions, { state, kept = {}, signal }) {
    const isKept = ({ path, options }) => options.some(x => x.profileId === kept[path]);
    const choices = Object.fromEntries(decisions.filter(isKept).map(({ path }) => [path, kept[path]]));

    /** @type {Map<string, StackDecision[]>} */
    const requests = new Map();
    for (const decision of decisions.filter(x => !isKept(x))) {
        requests.set(decision.decisionProfileId, [...(requests.get(decision.decisionProfileId) ?? []), decision]);
    }

    /** @type {string[]} */
    const problems = [];
    await Promise.all([...requests].map(async ([decisionProfileId, group]) => {
        const questions = Object.fromEntries(group.map(({ instruction, options }, index) => [`g${index + 1}`, {
            type: 'choice',
            instruction: instruction?.trim() || DEFAULT_SELECTION_INSTRUCTION,
            options: options.map(({ id, label, description }) => ({ id, label, description })),
        }]));
        try {
            const result = await evaluateDecisions({ profileId: decisionProfileId || undefined, state, questions, signal, consumer: 'profile-stack' });
            group.forEach(({ path, name, options }, index) => {
                const answer = result.answers[`g${index + 1}`];
                const chosen = answer?.status === 'ok' ? options.find(x => x.id === answer.value) : null;
                if (chosen) choices[path] = chosen.profileId;
                else problems.push(`${name}: ${result.error?.message ?? t`The decision model did not choose.`}`);
            });
        } catch (error) {
            if (!(error instanceof DecisionError)) throw error;
            problems.push(`${group.map(x => x.name).join(', ')}: ${error.message}`);
        }
    }));
    if (problems.length && !signal?.aborted) warnAboutFallback(problems.join(' '));
    return choices;
}

/** @param {string} problem Why the chosen settings are not used */
export function warnAboutFallback(problem) {
    toastr.warning(problem, t`The fallback settings are used for this reply`, { preventDuplicates: true });
}

/**
 * Chooses for the selected profile how a reply is written.
 * @param {object} options Options
 * @param {object} options.state What the choice is based on
 * @param {string[]} options.requiredMedia Media types the model has to see
 * @param {import('../../openai.js').GenerationRoute|null} options.record What wrote the message that is written again or continued, if that has to be kept
 * @param {AbortSignal} [options.signal] Signal to cancel
 * @returns {Promise<import('../../openai.js').GenerationConnection|null>} Connection, or null if it was cancelled
 */
export async function chooseStackConnection({ state, requiredMedia, record, signal }) {
    const setup = await readLiveSetup();
    if (setup.mainApi !== 'openai') {
        if (!wasTextCompletionExplained) toastr.info(t`Adaptive profiles in a stack only work with Chat Completion for now. The fallback is used.`);
        wasTextCompletionExplained = true;
        return selectedConnection;
    }

    const profileId = getSelectedId();
    const profiles = getProfiles();
    const layers = getLiveLayers();
    const loaded = resolveComposition({ profiles, profileId, live: layers });
    // What the user changed by hand wins over every choice
    const live = { ...layers, ...getManualLayer(loaded.profile, setup) };
    const kept = record?.reason === SELECTED_REASON && (record.profileId || null) === profileId ? record.choices : {};
    const choices = await decideStack(getStackDecisions({ profiles, profileId, live }), { state, kept, signal });
    if (signal?.aborted) return null;

    try {
        const after = resolveComposition({ profiles, profileId, live, attempt: { choices } });
        const name = getProfileById(profileId)?.name ?? '';
        assertUsable(after, name);
        const change = getStackChange({ before: resolveComposition({ profiles, profileId, live }), after, mode: setup.mode, presetValues: setup.presetValues });
        if (!change) return selectedConnection;
        const names = [...new Set(Object.values(choices))].map(id => getProfileById(id)?.name);
        const connection = createChangedConnection(change, { profileId: profileId ?? '', name: [name, ...names].filter(Boolean).join(' + '), reason: SELECTED_REASON, choices });
        const [chosen, current] = [connection, selectedConnection].map(x => getConnectionCapabilities(x).media);
        if (requiredMedia.some(x => chosen[x] === false && current[x] !== false)) throw new Error(t`The chosen model cannot see the attached media.`);
        return connection;
    } catch (error) {
        console.warn('The chosen settings of the stack cannot be used', error);
        warnAboutFallback(error.message);
        return selectedConnection;
    }
}
