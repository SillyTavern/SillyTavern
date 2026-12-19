import { characters, chat, chat_metadata, event_types, eventSource, getCurrentChatId, name1, name2, online_status, saveSettingsDebounced, this_chid } from '../../../script.js';
import { getPendingFileAttachments } from '../../chats.js';
import { getStackDecisions } from '../../connection-profiles/composition.js';
import { getProfileKind, normalizeProfile, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { flattenProfile, isComposedProfile, resolveSavedProfile } from '../../connection-profiles/resolve.js';
import { getProfileById, getProfiles, isConnectionManagerEnabled } from '../../connection-profiles/store.js';
import { MEDIA_TYPE } from '../../constants.js';
import { saveMetadataDebounced } from '../../extensions.js';
import { ConnectionManagerRequestService } from '../shared.js';
import { createProfileConnection, getConnectionCapabilities } from '../../generation-connection.js';
import { selected_group } from '../../group-chats.js';
import { t } from '../../i18n.js';
import { selectedConnection } from '../../openai.js';
import { buildSelectionOptions, DEFAULT_SELECTION_INSTRUCTION, resolveCandidates } from './candidates.js';
import { getMessagesForGeneration, getRecentMessages } from './chat-state.js';
import { selectConnectionProfile } from './selection.js';
import { getDecisionSettings, isDecisionModelsEnabled } from './settings.js';
import { chooseStackConnection, decideStack, hasStackDecisions, SELECTED_REASON, warnAboutFallback } from './stack-decisions.js';

/**
 * Lets an adaptive profile choose which saved connection writes a reply, or which partial profiles of a stack are used for it.
 *
 * The choice is made once per reply, before its prompt is built. Tool calls and continues of that reply keep the connection.
 * The selected connection stays selected. Background requests are never routed.
 */

/** Instead of an adaptive profile: the selected connection writes, even if a wider scope has one */
export const ROUTE_OFF = 'off';

export const ROUTE_SCOPES = Object.freeze({
    CHAT: 'chat',
    CHARACTER: 'character',
    GROUP: 'group',
    GLOBAL: 'global',
});

/** Why a connection wrote a reply. Saved with the message. */
const ROUTE_REASONS = Object.freeze({
    /** The decision model chose it */
    DECISION: 'decision',
    /** Nothing else could be used */
    ONLY_OPTION: 'only_option',
    /** There was no valid decision, and the route has a fallback */
    FALLBACK: 'fallback',
    /** The user chose it for this reply */
    PIN: 'pin',
    /** It wrote the message that is continued or written again */
    KEPT: 'kept',
});

/** Chat metadata with the adaptive profile of a chat */
const METADATA_KEY = 'decision_route';

/** Connection of the next reply. Deliberately not saved. */
let pinnedProfileId = '';

/**
 * Finds the setting that applies: the one of the chat, then the character, the group, and all chats.
 * Without the Connection Manager there is none, because nothing would show the user why another connection writes.
 * @returns {{scope: string, profileId: string}|null} Adaptive profile, or null if the selected connection writes
 */
export function getActiveRoute() {
    if (!isDecisionModelsEnabled() || !isConnectionManagerEnabled()) return null;
    const { routing } = getDecisionSettings();
    const avatar = characters[this_chid]?.avatar;
    const found = [
        { scope: ROUTE_SCOPES.CHAT, profileId: chat_metadata?.[METADATA_KEY] },
        { scope: ROUTE_SCOPES.CHARACTER, profileId: avatar && routing.characters[avatar] },
        { scope: ROUTE_SCOPES.GROUP, profileId: selected_group && routing.groups[selected_group] },
        { scope: ROUTE_SCOPES.GLOBAL, profileId: routing.profileId },
    ].find(x => x.profileId);
    return found && found.profileId !== ROUTE_OFF ? { scope: found.scope, profileId: String(found.profileId) } : null;
}

function assertProfilesInUse() {
    if (!isConnectionManagerEnabled()) throw new Error(t`The Connection Manager is switched off.`);
}

/**
 * Sets which adaptive profile is used.
 * @param {string} profileId Id of an adaptive profile, `off` for the selected connection, or empty to follow the wider scope
 * @param {string} [scope] One of `ROUTE_SCOPES`
 */
export function setRoute(profileId, scope = ROUTE_SCOPES.GLOBAL) {
    if (profileId && profileId !== ROUTE_OFF) {
        assertProfilesInUse();
        readRoute(profileId);
    }
    const { routing } = getDecisionSettings();
    const setEntry = (entries, key) => {
        if (profileId) entries[key] = profileId;
        else delete entries[key];
    };

    switch (scope) {
        case ROUTE_SCOPES.GLOBAL:
            routing.profileId = profileId === ROUTE_OFF ? '' : profileId;
            break;
        case ROUTE_SCOPES.CHARACTER:
            if (!characters[this_chid]) throw new Error(t`No character is selected.`);
            setEntry(routing.characters, characters[this_chid].avatar);
            break;
        case ROUTE_SCOPES.GROUP:
            if (!selected_group) throw new Error(t`No group is selected.`);
            setEntry(routing.groups, selected_group);
            break;
        case ROUTE_SCOPES.CHAT:
            if (!getCurrentChatId()) throw new Error(t`No chat is open.`);
            setEntry(chat_metadata, METADATA_KEY);
            saveMetadataDebounced();
            return;
        default:
            throw new Error(t`There is no scope "${scope}".`);
    }
    saveSettingsDebounced();
}

/**
 * Chooses the connection of the next reply by hand. No decision is made for it.
 * @param {string} profileId Id of a completion profile, or empty to remove the choice
 * @throws {Error} If the profile cannot write, or the extension is switched off
 */
export function pinNextReply(profileId) {
    if (!isDecisionModelsEnabled()) throw new Error(t`The extension "Decision Models" is switched off.`);
    if (profileId) {
        assertProfilesInUse();
        createWriter(profileId, ROUTE_REASONS.PIN);
    }
    pinnedProfileId = profileId || '';
}

/**
 * @returns {string} Id of the connection chosen for the next reply, or an empty text
 */
export function getPinnedProfileId() {
    return pinnedProfileId;
}

/**
 * Tells whether a reply may use another connection than the selected one.
 * @param {string} type Generation type
 * @returns {boolean} Always false for background requests
 */
export function hasGenerationRoute(type) {
    if (type === 'quiet') return false;
    return !!pinnedProfileId || !!getActiveRoute() || (isDecisionModelsEnabled() && online_status !== 'no_connection' && hasStackDecisions());
}

/**
 * @param {string} profileId Id of an adaptive profile
 * @returns {import('../../connection-profiles/model.js').AdaptiveProfile} Copy of the profile in its saved form
 */
function readRoute(profileId) {
    const profile = getProfileById(profileId);
    if (!profile) throw new Error(t`The adaptive profile does not exist anymore. Choose another one, or use "/route off".`);
    if (getProfileKind(profile) !== PROFILE_KINDS.ADAPTIVE) throw new Error(t`"${profile.name}" is not an adaptive profile.`);
    return normalizeProfile(profile);
}

/**
 * @param {string} profileId Id of a completion profile
 * @param {string} reason One of `ROUTE_REASONS`
 * @param {{routeId?: string, classId?: string|null, choices?: Record<string, string>}} [origin] Adaptive profile and class that led to it, and what was chosen in its stack
 * @returns {import('../../openai.js').GenerationConnection} Connection that records this with the message
 */
function createWriter(profileId, reason, { routeId, classId, choices = {} } = {}) {
    const profile = getProfileById(profileId);
    if (!profile) throw new Error(t`The connection profile does not exist.`);
    const resolved = isComposedProfile(profile) ? resolveSavedProfile(profileId, { attempt: { choices } }).profile : profile;
    return createProfileConnection(resolved, {
        profileId, name: profile.name, reason,
        ...(routeId ? { routeId } : {}),
        ...(classId ? { classId } : {}),
        ...(Object.keys(choices).length ? { choices } : {}),
    });
}

/**
 * Does the same, and first lets the adaptive profiles in its stack choose.
 * @param {string} profileId Id of a completion profile
 * @param {string} reason One of `ROUTE_REASONS`
 * @param {object} options Options
 * @param {string} options.type Generation type
 * @param {{routeId?: string, classId?: string|null}} [options.origin] See `createWriter`
 * @param {AbortSignal} [options.signal] Signal to cancel
 * @returns {Promise<import('../../openai.js').GenerationConnection|null>} Connection, or null if it was cancelled
 */
async function createDecidedWriter(profileId, reason, { type, origin = {}, signal }) {
    const decisions = getStackDecisions({ profiles: getProfiles(), profileId });
    if (!decisions.length) return createWriter(profileId, reason, origin);
    const choices = await decideStack(decisions, { state: getRouteState(type), signal });
    if (signal?.aborted) return null;
    try {
        return createWriter(profileId, reason, { ...origin, choices });
    } catch (error) {
        const writer = createWriter(profileId, reason, origin);
        warnAboutFallback(error.message);
        return writer;
    }
}

/**
 * Gets the kinds of media in the message that is answered. A connection that cannot see them is not offered.
 * @param {string} type Generation type
 * @returns {string[]} Media types
 */
function getRequiredMedia(type) {
    const isSending = !type || type === 'normal';
    const pending = isSending ? getPendingFileAttachments().map(x => MEDIA_TYPE.getFromMime(x.type)) : [];
    const hasPendingText = isSending && String($('#send_textarea').val() ?? '').trim();
    const answered = pending.length || hasPendingText ? null : chat.findLast(x => x.is_user && !x.is_system);
    const types = [...pending, ...(Array.isArray(answered?.extra?.media) ? answered.extra.media.map(x => x?.type) : [])];
    return [MEDIA_TYPE.IMAGE, MEDIA_TYPE.VIDEO, MEDIA_TYPE.AUDIO].filter(x => types.includes(x));
}

/**
 * Checks by fixed rules whether a connection can write this reply. No description and no model can change the result.
 * @param {any} profile Completion profile
 * @param {string[]} requiredMedia Media types the model has to see
 * @returns {string|null} Why it cannot, or null
 */
function getExclusion(profile, requiredMedia) {
    try {
        const { media } = getConnectionCapabilities(createProfileConnection(flattenProfile(profile)));
        if (requiredMedia.some(x => media[x] === false)) return t`It cannot see the attached media.`;
        if (requiredMedia.some(x => media[x] === null)) return t`It is not known whether it can see the attached media. Connect to it once to load its models.`;
        return null;
    } catch (error) {
        return error.message;
    }
}

/**
 * Gets what the decision is based on. The prompt is not part of it, because it is built for the connection that is chosen here.
 * @param {string} type Generation type
 * @returns {object} State
 */
function getRouteState(type) {
    const visible = chat.filter(x => !x.is_system && typeof x.mes === 'string');
    const { routing } = getDecisionSettings();
    return {
        task: `Write the next message of ${type === 'impersonate' ? name1 : name2}`,
        messages: type === 'continue' ? getRecentMessages(routing.messages) : getMessagesForGeneration(routing.messages, type),
        // Only an estimate: each model counts differently
        chat_history: { messages: visible.length, estimated_tokens: Math.round(visible.reduce((sum, x) => sum + x.mes.length, 0) / 4) },
    };
}

/**
 * Gets what wrote the message that is continued or written again, if it has to be kept.
 * @param {string} type Generation type
 * @returns {import('../../openai.js').GenerationRoute|null} Record of that message, or null to decide
 */
function getKeptRecord(type) {
    const isRewrite = ['swipe', 'regenerate'].includes(type) && getDecisionSettings().routing.swipe === 'preserve';
    const message = chat[chat.length - 1];
    if ((type !== 'continue' && !isRewrite) || !message || message.is_user) return null;

    // A new swipe is already empty here, and the message before it is the last one that was saved.
    const record = type === 'swipe'
        ? message.swipe_info?.findLast(x => x?.extra?.route)?.extra.route
        : message.extra?.route;
    return record ?? null;
}

/**
 * Gets the connection that wrote the message that is continued or written again, if it has to be kept.
 * @param {string} type Generation type
 * @param {import('../../connection-profiles/model.js').AdaptiveProfile} route Active adaptive profile
 * @returns {import('../../openai.js').GenerationConnection|null} Connection, or null to decide
 */
function getKeptWriter(type, route) {
    const record = getKeptRecord(type);
    if (!record?.profileId || record.reason === SELECTED_REASON) return null;

    // Without a route, the user chose it. Otherwise it still has to be one the route may use.
    const allowed = [...route.candidates.map(x => x.profileId), route.fallbackProfileId];
    if (record.routeId && (record.routeId !== route.id || !allowed.includes(record.profileId))) return null;
    const profile = getProfileById(record.profileId);
    if (!profile || getExclusion(profile, getRequiredMedia(type))) return null;
    return createWriter(record.profileId, ROUTE_REASONS.KEPT, record);
}

/**
 * Chooses the connection that writes a reply. This does not change anything that is selected.
 * @param {string} type Generation type
 * @param {object} [options] Options
 * @param {AbortSignal} [options.signal] Signal to cancel
 * @returns {Promise<import('../../openai.js').GenerationConnection|null>} Connection, or null if it was cancelled
 * @throws {Error} If no connection may be used. The reply is not written by any other connection then.
 */
export async function chooseGenerationConnection(type, { signal } = {}) {
    if (pinnedProfileId) {
        const profileId = pinnedProfileId;
        pinnedProfileId = '';
        return await createDecidedWriter(profileId, ROUTE_REASONS.PIN, { type, signal });
    }

    const active = getActiveRoute();
    if (!active) {
        const record = getKeptRecord(type);
        // The selected settings wrote it, without any choice of a decision model
        if (type === 'continue' && !record) return selectedConnection;
        return await chooseStackConnection({ state: getRouteState(type), requiredMedia: getRequiredMedia(type), record, signal });
    }
    const route = readRoute(active.profileId);
    const kept = getKeptWriter(type, route);
    if (kept) return kept;

    const requiredMedia = getRequiredMedia(type);
    const selection = await selectConnectionProfile({
        state: getRouteState(type),
        candidates: route.candidates.map(x => ({ profileId: x.profileId, routeDescription: x.description })),
        classes: route.classes,
        instruction: route.routingInstruction,
        decisionProfileId: route.decisionProfileId || undefined,
        getExclusion: profile => getExclusion(profile, requiredMedia),
        signal,
        consumer: 'routing',
    });
    if (signal?.aborted) return null;
    if (selection.status === 'selected') {
        return await createDecidedWriter(selection.profileId, selection.reason === 'decision' ? ROUTE_REASONS.DECISION : ROUTE_REASONS.ONLY_OPTION, { type, origin: { routeId: route.id, classId: selection.classId }, signal });
    }

    const problem = selection.status === 'no_candidates'
        ? t`None of the connections of "${route.name}" can be used.` + ' ' + selection.candidates.map(x => `${x.name || x.profileId}: ${x.reason}`).join(' ')
        : selection.decision?.error?.message || t`The decision model did not choose a connection.`;
    if (!route.fallbackProfileId) throw new Error(problem);
    const fallback = getProfileById(route.fallbackProfileId);
    const exclusion = fallback ? getExclusion(fallback, requiredMedia) : t`The connection profile does not exist.`;
    if (exclusion) throw new Error(`${problem} ${t`The fallback connection cannot be used either.`} ${exclusion}`);
    toastr.warning(problem, t`The fallback connection writes this reply`, { preventDuplicates: true });
    return await createDecidedWriter(route.fallbackProfileId, ROUTE_REASONS.FALLBACK, { type, origin: { routeId: route.id }, signal });
}

/**
 * @typedef {object} RouteTest
 * @property {string} routeId Adaptive profile
 * @property {string} name Name of it
 * @property {(import('./candidates.js').ResolvedCandidate & {capabilities: import('../../generation-connection.js').ConnectionCapabilities|null})[]} candidates Every connection of the route, and why it cannot be used
 * @property {import('./candidates.js').SelectionOption[]} options What the decision model chooses from
 * @property {string} instruction What it is asked
 * @property {object} state What it is shown
 * @property {string} fallbackProfileId Connection without a valid decision
 * @property {boolean} needsRequest Whether a reply needs a request to the decision model. It may cost money.
 * @property {boolean} asked Whether this test sent that request
 * @property {import('./selection.js').ProfileSelection|null} selection Result of the request, or null if nothing was sent
 */

/**
 * Shows what an adaptive profile would do for the next reply. Nothing is written, selected or saved.
 * @param {object} [options] Options
 * @param {string} [options.routeId] Adaptive profile. Default: the active one.
 * @param {boolean} [options.live=false] Really ask the decision model. Without it, nothing is sent.
 * @param {AbortSignal} [options.signal] Signal to cancel
 * @returns {Promise<RouteTest>} Result
 */
export async function testRoute({ routeId, live = false, signal } = {}) {
    const id = routeId || getActiveRoute()?.profileId;
    if (!id) throw new Error(t`No adaptive profile is active.`);
    const route = readRoute(id);
    const requiredMedia = getRequiredMedia('normal');
    const candidates = route.candidates.map(x => ({ profileId: x.profileId, routeDescription: x.description }));
    const rules = {
        isSupported: profile => ConnectionManagerRequestService.isProfileSupported(profile),
        getExclusion: profile => getExclusion(profile, requiredMedia),
        needsDescription: route.classes.length === 0,
    };
    const resolved = resolveCandidates(candidates, getProfiles(), rules);
    const options = buildSelectionOptions(resolved, route.classes);
    const state = getRouteState('normal');
    const getCapabilities = candidate => {
        try {
            return getConnectionCapabilities(createProfileConnection(flattenProfile(getProfileById(candidate.profileId))));
        } catch {
            return null;
        }
    };
    const asked = live && options.length > 1;
    return {
        routeId: route.id,
        name: route.name,
        candidates: resolved.map(x => ({ ...x, capabilities: getCapabilities(x) })),
        options,
        instruction: route.routingInstruction || DEFAULT_SELECTION_INSTRUCTION,
        state,
        fallbackProfileId: route.fallbackProfileId,
        needsRequest: options.length > 1,
        asked,
        selection: asked
            ? await selectConnectionProfile({ state, candidates, classes: route.classes, instruction: route.routingInstruction, decisionProfileId: route.decisionProfileId || undefined, getExclusion: rules.getExclusion, signal, consumer: 'route-test' })
            : null,
    };
}

/** Keeps the saved choices correct when characters or profiles change. */
export function initGenerationRoutes() {
    eventSource.on(event_types.CHARACTER_RENAMED, (oldAvatar, newAvatar) => {
        const { characters: entries } = getDecisionSettings().routing;
        if (!entries[oldAvatar]) return;
        entries[newAvatar] = entries[oldAvatar];
        delete entries[oldAvatar];
        saveSettingsDebounced();
    });
    eventSource.on(event_types.CHARACTER_DELETED, ({ character }) => {
        const { characters: entries } = getDecisionSettings().routing;
        if (!entries[character?.avatar]) return;
        delete entries[character.avatar];
        saveSettingsDebounced();
    });
    eventSource.on(event_types.CONNECTION_PROFILE_DELETED, profile => {
        if (getProfileKind(profile) !== PROFILE_KINDS.ADAPTIVE) return;
        const { routing } = getDecisionSettings();
        if (routing.profileId === profile.id) routing.profileId = '';
        for (const entries of [routing.characters, routing.groups]) {
            for (const key of Object.keys(entries)) if (entries[key] === profile.id) delete entries[key];
        }
        saveSettingsDebounced();
    });
}
