import { extension_settings } from '../extensions.js';
import { t, translate } from '../i18n.js';
import { resolveComposition } from './composition.js';

/**
 * Turns a saved completion profile with its stack into one flat profile, for everything that writes or connects. It applies nothing.
 */

/** @typedef {import('./composition.js').ResolvedComposition} ResolvedComposition */
/** @typedef {import('./composition.js').TemporaryLayers} TemporaryLayers */

/**
 * @param {any} profile Saved profile
 * @returns {boolean} Whether other profiles belong to it
 */
export function isComposedProfile(profile) {
    return Boolean(profile?.stack?.length || profile?.connectionProfileId);
}

/**
 * Refuses a result in which something is missing. Using the rest could send messages to another server than the user expects.
 * @param {ResolvedComposition} composition Result
 * @param {string} name Name of the profile
 * @throws {Error} With the reasons, for people
 */
export function assertUsable(composition, name) {
    if (composition.isUsable) return;
    const problems = [...new Set(composition.issues.filter(x => x.blocking).map(x => translate(x.message)))];
    throw new Error(`${t`A part of the profile "${name}" cannot be used.`} ${problems.join(' ')}`);
}

/**
 * Resolves a saved completion profile with everything that belongs to it.
 * @param {string} id Profile id
 * @param {object} [options] Options
 * @param {TemporaryLayers} [options.live] What is in use on top of it
 * @param {TemporaryLayers} [options.attempt] What is added for a single reply
 * @returns {ResolvedComposition} Result. Its `profile` is one flat profile.
 * @throws {Error} If a part is missing or broken
 */
export function resolveSavedProfile(id, { live, attempt } = {}) {
    const profiles = extension_settings.connectionManager?.profiles ?? [];
    const name = profiles.find(x => x.id === id)?.name;
    if (name === undefined) throw new Error(t`The connection profile does not exist.`);
    const composition = resolveComposition({ profiles, profileId: id, live, attempt });
    assertUsable(composition, name);
    return composition;
}

/**
 * Does the same for profile data that the caller already has, such as a copy taken for one request.
 * @param {any} profile Completion profile. One without a stack is returned as it is.
 * @returns {any} Flat profile
 * @throws {Error} If a part is missing or broken
 */
export function flattenProfile(profile) {
    if (!isComposedProfile(profile)) return profile;
    const others = (extension_settings.connectionManager?.profiles ?? []).filter(x => x.id !== profile.id);
    const composition = resolveComposition({ profiles: [...others, profile], profileId: profile.id });
    assertUsable(composition, profile.name ?? '');
    return composition.profile;
}
