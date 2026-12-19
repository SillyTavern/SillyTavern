import { event_types, eventSource, saveSettingsDebounced } from '../../script.js';
import { extension_settings } from '../extensions.js';
import { ConnectionManagerRequestService } from '../extensions/shared.js';
import { t } from '../i18n.js';
import { getUniqueName, uuidv4 } from '../utils.js';
import { exportProfiles, findProfileExact, getProfileKind, getProfileMetadata, importProfiles, normalizeProfile, PROFILE_KINDS, validateProfile } from './model.js';

/**
 * The saved Connection Profiles of the user. There is one list for all kinds, and it is the one the Connection Manager has always used.
 * This works without the Connection Manager interface. It never changes the active connection.
 */

/**
 * Tells whether the user has the Connection Manager switched on. Without it, saved profiles stay, but nothing loads them or writes with them.
 * @returns {boolean} True if profiles are in use
 */
export function isConnectionManagerEnabled() {
    return !extension_settings.disabledExtensions.includes('connection-manager');
}

/**
 * @returns {any[]} The saved list itself
 */
export function getProfiles() {
    return extension_settings.connectionManager?.profiles ?? [];
}

/**
 * @param {string} id Profile id
 * @returns {any|null} Saved profile
 */
export function getProfileById(id) {
    return getProfiles().find(x => x.id === id) ?? null;
}

/**
 * @param {string} value Id or exact name
 * @returns {any|null} Saved profile. Similar names do not count.
 */
export function findProfile(value) {
    return findProfileExact(getProfiles(), value);
}

/**
 * @param {any} profile Saved profile
 * @returns {import('./model.js').ProfileMetadata} Metadata without addresses, keys and references to them
 */
function toMetadata(profile) {
    return getProfileMetadata(profile, getProfiles(), x => ConnectionManagerRequestService.isProfileSupported(x));
}

/**
 * Lists the saved profiles without anything secret.
 * @param {object} [filter] Filter
 * @param {string} [filter.kind] Only this kind
 * @returns {import('./model.js').ProfileMetadata[]} Metadata, sorted by name
 */
export function listProfileMetadata({ kind } = {}) {
    return getProfiles()
        .filter(x => !kind || getProfileKind(x) === kind)
        .map(toMetadata)
        .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @param {string} id Profile id
 * @returns {import('./model.js').ProfileMetadata|null} Metadata without anything secret
 */
export function getProfileMetadataById(id) {
    const profile = getProfileById(id);
    return profile ? toMetadata(profile) : null;
}

/**
 * Creates or changes a decision profile or an adaptive profile.
 * @param {any} data Profile. With the id of a saved profile, its fields are changed. Otherwise a new profile is created.
 * @returns {Promise<import('./model.js').ProfileMetadata>} Metadata of the saved profile
 * @throws {Error} If the profile is not valid. Nothing is saved then.
 */
export async function saveProfile(data) {
    const existing = data?.id ? getProfileById(data.id) : null;
    const kind = getProfileKind(existing ?? data);
    if (kind === PROFILE_KINDS.COMPLETION) {
        throw new Error(t`This kind of profile is created from the active connection. Use the Connection Manager.`);
    }
    if (existing && data.kind !== undefined && data.kind !== existing.kind) {
        throw new Error(t`The kind of a profile cannot be changed.`);
    }

    const profile = normalizeProfile({ ...existing, ...data, id: existing?.id ?? uuidv4() });
    const issues = validateProfile(profile, getProfiles());
    if (issues.length) {
        throw new Error(issues.map(x => x.message).join(' '));
    }

    if (existing) {
        const oldProfile = structuredClone(existing);
        Object.assign(existing, profile);
        if (!profile.limits) delete existing.limits;
        saveSettingsDebounced();
        await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, existing);
        return toMetadata(existing);
    }
    getProfiles().push(profile);
    saveSettingsDebounced();
    await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, profile);
    return toMetadata(profile);
}

/**
 * Changes the description of any profile, and nothing else.
 * @param {string} id Profile id
 * @param {string} description New description. Empty removes it.
 * @returns {Promise<void>}
 */
export async function setProfileDescription(id, description) {
    const profile = getProfileById(id);
    if (!profile) throw new Error(t`The connection profile does not exist.`);
    const oldProfile = structuredClone(profile);
    profile.description = String(description ?? '').trim();
    saveSettingsDebounced();
    await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
}

/**
 * @param {string} id Profile id
 * @param {string} [name] Name of the copy
 * @returns {Promise<import('./model.js').ProfileMetadata>} Metadata of the copy, which has an id of its own
 */
export async function duplicateProfile(id, name) {
    const source = getProfileById(id);
    if (!source) throw new Error(t`The connection profile does not exist.`);
    const isTaken = value => getProfiles().some(x => x.name === value);
    if (name && isTaken(name)) throw new Error(t`A profile with the same name already exists.`);
    const copy = { ...structuredClone(source), id: uuidv4(), name: name || getUniqueName(source.name, isTaken) };
    getProfiles().push(copy);
    saveSettingsDebounced();
    await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, copy);
    return toMetadata(copy);
}

/**
 * Deletes a decision profile or an adaptive profile. Completion profiles are deleted in the Connection Manager, which also handles the active one.
 * Profiles that refer to the deleted one keep the reference and report it as missing.
 * @param {string} id Profile id
 * @returns {Promise<void>}
 */
export async function deleteProfile(id) {
    const profile = getProfileById(id);
    if (!profile) throw new Error(t`The connection profile does not exist.`);
    if (getProfileKind(profile) === PROFILE_KINDS.COMPLETION) {
        throw new Error(t`This kind of profile is deleted in the Connection Manager.`);
    }
    const profiles = getProfiles();
    profiles.splice(profiles.indexOf(profile), 1);
    saveSettingsDebounced();
    await eventSource.emit(event_types.CONNECTION_PROFILE_DELETED, profile);
}

/**
 * @param {string[]} ids Profile ids
 * @returns {import('./model.js').ProfileExport} Content for an export file, without keys and request headers
 */
export function exportProfilesById(ids) {
    return exportProfiles(ids.map(id => {
        const profile = getProfileById(id);
        if (!profile) throw new Error(t`The connection profile does not exist.`);
        return profile;
    }));
}

/**
 * Adds the profiles of an export file. Existing profiles are not changed.
 * @param {any} data Content of an export file
 * @returns {Promise<{profiles: import('./model.js').ProfileMetadata[], issues: {profile: string, issues: import('./model.js').ProfileIssue[]}[]}>} Added profiles, and what has to be repaired by hand
 */
export async function importProfilesFromData(data) {
    const { profiles, issues } = importProfiles(data, getProfiles(), {
        createId: uuidv4,
        getUniqueName: (name, taken) => getUniqueName(name, value => taken.includes(value)),
    });
    getProfiles().push(...profiles);
    saveSettingsDebounced();
    for (const profile of profiles) {
        await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, profile);
    }
    return { profiles: profiles.map(toMetadata), issues };
}
