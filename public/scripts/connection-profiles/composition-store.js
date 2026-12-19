import { lodash } from '../../lib.js';
import { event_types, eventSource, saveSettingsDebounced } from '../../script.js';
import { extension_settings } from '../extensions.js';
import { t } from '../i18n.js';
import { getUniqueName, uuidv4 } from '../utils.js';
import { CUSTOM_CONNECTION_FIELDS, findCycle, getProfileMode, getSettingEffect, PROFILE_SETTINGS, resolveComposition } from './composition.js';
import { getProfileKind, isCompletionProfile, PROFILE_KINDS } from './model.js';
import { getProfileById, getProfiles } from './store.js';

/**
 * Saves partial profiles, stacks and shared connections, and keeps what is on top of the selected profile only for now.
 * It never changes the settings in use. Whoever changes something about the selected profile has to load it again afterwards.
 */

/** Where a request goes and with which key. These always stay together when a connection is shared. */
const CONNECTION_KEYS = ['api', 'custom-connection', 'api-url', 'secret-id', 'proxy', 'openrouter-providers', 'additional-parameters'];

/** Parts of a connection that a profile can have of its own while it shares the rest */
const FREE_KEYS = ['model', 'prompt-post-processing'];

/** Start of the path of everything that is on top only for now */
const LIVE = 'live';

/** @typedef {import('./composition.js').StackedProfile} StackedProfile */
/** @typedef {import('./composition.js').TemporaryLayers} TemporaryLayers */

/**
 * @typedef {object} PartialDraft
 * @property {string} [id] Id of an existing partial profile
 * @property {string} name Name
 * @property {string} description When to use it
 * @property {Record<string, any>} values All its settings by setting key. Others are left alone when it is loaded.
 * @property {'cc'|'tc'} mode Mode of the API the values were made for
 * @property {string[]} onlyFor Profiles on which it is offered. Empty: all.
 * @property {string} [stackOn] Profile to put it on top of
 */

/** @typedef {() => Promise<void>} Undo Takes a change back. Rejects without changing anything if one of the profiles was changed again since then. */

/**
 * @typedef {object} LastOrganize The last change made from a suggestion, with what is needed to take it back
 * @property {'connection'|'variant'} type Type of the suggestion
 * @property {number} count Number of profiles that took part
 * @property {any[]} before Changed profiles as they were
 * @property {any[]} after The same profiles as they were saved then
 * @property {any[]} created New profiles
 */

/** @returns {string|null} Id of the selected profile */
function getSelectedId() {
    return extension_settings.connectionManager?.selectedProfile ?? null;
}

/**
 * What the user turned on, turned off, chose or put on top of the selected profile only for now. Another selected profile starts without any of it.
 * It is saved next to the current settings, which already contain its values. Otherwise they would look like manual changes after a reload.
 * @returns {{enabled: Record<string, boolean>, choices: Record<string, string>, stack: StackedProfile[]}} Layers for `resolveComposition()`. They are a copy.
 */
export function getLiveLayers() {
    const saved = extension_settings.connectionManager?.liveLayers;
    const { enabled = {}, choices = {}, stack = [] } = saved?.profileId === getSelectedId() ? saved : {};
    return structuredClone({ enabled, choices, stack });
}

/** Forgets what is in use only for now, for example because the profile is loaded again. */
export function clearLiveLayers() {
    delete extension_settings.connectionManager.liveLayers;
    saveSettingsDebounced();
}

/**
 * Changes what is in use only for now.
 * @param {(next: ReturnType<typeof getLiveLayers>) => void} change Changes a copy
 * @returns {() => void} Puts back what was there before
 */
function changeLive(change) {
    const write = (layers) => {
        extension_settings.connectionManager.liveLayers = { profileId: getSelectedId(), ...layers };
        saveSettingsDebounced();
    };
    const before = getLiveLayers();
    const next = getLiveLayers();
    change(next);
    write(next);
    return () => write(before);
}

/**
 * @param {string} path Stacked profile
 * @param {boolean} enabled Whether it is on for now
 * @returns {() => void} Puts back what was there before
 */
export function setLiveEnabled(path, enabled) {
    return changeLive(next => { next.enabled[path] = enabled; });
}

/**
 * @param {string} path Adaptive profile in the stack
 * @param {string} choice Candidate, or `NO_OPTION`. Empty: a decision for each reply.
 * @returns {() => void} Puts back what was there before
 */
export function setLiveChoice(path, choice) {
    return changeLive(next => {
        if (choice) next.choices[path] = choice;
        else delete next.choices[path];
    });
}

/**
 * @param {string} profileId Profile to put on top of what is in use
 * @returns {() => void} Puts back what was there before
 */
export function stackForNow(profileId) {
    assertStackable(profileId);
    if (profileId === getSelectedId()) throw new Error(t`A profile cannot be on top of itself.`);
    return changeLive(next => { next.stack.push({ id: uuidv4(), profileId }); });
}

/**
 * @param {string} id Profile id
 * @returns {any} Saved completion profile
 */
function getCompletionProfile(id) {
    const profile = getProfileById(id);
    if (!profile || !isCompletionProfile(profile)) throw new Error(t`The connection profile does not exist.`);
    return profile;
}

/** @param {string} profileId Profile that should be on top of another one */
function assertStackable(profileId) {
    const profile = getProfileById(profileId);
    if (!profile) throw new Error(t`The connection profile does not exist.`);
    if (![PROFILE_KINDS.COMPLETION, PROFILE_KINDS.ADAPTIVE].includes(getProfileKind(profile))) throw new Error(t`This profile cannot be on top of another one.`);
}

/**
 * Saves changed copies of profiles. The saved objects stay the same ones, because others hold on to them.
 * @param {any[]} drafts Changed copies of saved profiles
 * @param {any[]} [created] New profiles
 * @returns {Promise<Undo>} Takes all of it back
 */
async function commit(drafts, created = []) {
    const changes = drafts.map(draft => ({ saved: getProfileById(draft.id), before: structuredClone(getProfileById(draft.id)), after: structuredClone(draft) }));
    const additions = structuredClone(created);
    changes.forEach(({ saved, after }) => replaceContent(saved, after));
    getProfiles().push(...created);
    saveSettingsDebounced();
    for (const profile of created) await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, profile);
    for (const { saved, before } of changes) await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, before, saved);

    return async () => {
        const isUnchanged = [...changes.map(x => x.after), ...additions].every(after => lodash.isEqual(getProfileById(after.id), after));
        if (!isUnchanged) throw new Error(t`One of these profiles was changed again since then, so this cannot be undone.`);
        for (const { id } of additions) await remove(id);
        await commit(changes.map(x => x.before));
    };
}

/**
 * Saves a change that was made from a suggestion, so that it can be taken back later, also after a reload.
 * @param {Pick<LastOrganize, 'type'|'count'>} suggestion What was done
 * @param {any[]} drafts Changed copies of saved profiles
 * @param {any[]} [created] New profiles
 * @returns {Promise<Undo>} Takes it back
 */
async function commitSuggestion({ type, count }, drafts, created = []) {
    const before = drafts.map(({ id }) => structuredClone(getProfileById(id)));
    const undo = await commit(drafts, created);
    extension_settings.connectionManager.lastOrganize = structuredClone({ type, count, before, after: drafts, created });
    saveSettingsDebounced();
    return async () => {
        await undo();
        delete extension_settings.connectionManager.lastOrganize;
    };
}

/** @returns {Pick<LastOrganize, 'type'|'count'>|null} The last change made from a suggestion, as long as it can be taken back */
export function getLastOrganize() {
    /** @type {LastOrganize|undefined} */
    const last = extension_settings.connectionManager.lastOrganize;
    if (!last) return null;
    const isUnchanged = [...last.after, ...last.created].every(after => lodash.isEqual(getProfileById(after.id), after));
    if (isUnchanged) return { type: last.type, count: last.count };
    // The copies would keep addresses and headers that the user may have removed on purpose
    delete extension_settings.connectionManager.lastOrganize;
    saveSettingsDebounced();
    return null;
}

/**
 * Takes back the last change made from a suggestion.
 * @returns {Promise<Undo>} Makes the change again
 */
export async function undoLastOrganize() {
    if (!getLastOrganize()) throw new Error(t`One of these profiles was changed again since then, so this cannot be undone.`);
    /** @type {LastOrganize} */
    const { before, after, created } = extension_settings.connectionManager.lastOrganize;
    delete extension_settings.connectionManager.lastOrganize;
    for (const { id } of created) await remove(id);
    await commit(before);
    return async () => { await commit(after, created); };
}

/**
 * @param {any} target Object to change
 * @param {any} source Its new content
 */
function replaceContent(target, source) {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, structuredClone(source));
}

/** @param {string} id Profile to take out of the list */
async function remove(id) {
    const profiles = getProfiles();
    const [profile] = profiles.splice(profiles.findIndex(x => x.id === id), 1);
    saveSettingsDebounced();
    await eventSource.emit(event_types.CONNECTION_PROFILE_DELETED, profile);
}

/**
 * Deletes a completion profile that is not selected. Profiles that refer to it keep the reference and report it as missing.
 * @param {string} id Profile id
 * @returns {Promise<void>}
 */
export async function deleteUnselectedProfile(id) {
    getCompletionProfile(id);
    if (id === getSelectedId()) throw new Error(t`The selected profile is deleted in the Connection Manager.`);
    await remove(id);
}

/**
 * @param {string} name Name
 * @param {string} [id] Profile that may have this name already
 * @returns {boolean} Whether it cannot be used. `<None>` means no profile in commands.
 */
function isNameTaken(name, id) {
    return name === '<None>' || getProfiles().some(x => x.id !== id && x.name === name);
}

/**
 * Puts settings into the places where a profile saves them. Everything it does not have is excluded, so that updating the profile from the current setup does not add it.
 * @param {any} profile Profile without settings
 * @param {Record<string, any>} values Settings
 * @returns {any} Profile with exactly these settings
 */
function writeValues(profile, values) {
    const isField = (key) => Boolean(PROFILE_SETTINGS[key]) && !PROFILE_SETTINGS[key].generation;
    const fields = lodash.pickBy(values, (_, key) => isField(key));
    const generation = lodash.pickBy(values, (_, key) => !isField(key));
    const exclude = getModeKeys(profile).filter(key => isField(key) && !Object.hasOwn(values, key));
    return structuredClone({ ...profile, ...fields, ...(lodash.isEmpty(generation) ? {} : { values: generation }), exclude });
}

/**
 * @param {any} profile Completion profile
 * @returns {string[]} Settings that its type of API knows
 */
function getModeKeys(profile) {
    return Object.keys(PROFILE_SETTINGS).filter(key => PROFILE_SETTINGS[key].modes.includes(getProfileMode(profile)));
}

/**
 * Creates a partial profile, or changes an existing one.
 * @param {PartialDraft} draft Everything that should be saved
 * @returns {Promise<string>} Id of the profile
 */
export async function savePartialProfile({ id, name, description, values, mode, onlyFor, stackOn }) {
    const existing = id ? getCompletionProfile(id) : null;
    if (!name) throw new Error(t`Name cannot be empty.`);
    if (isNameTaken(name, id)) throw new Error(t`A profile with the same name already exists.`);

    // What else it has stays: its own stack, and fields of extensions or newer versions
    const kept = lodash.omit(existing, [...Object.keys(PROFILE_SETTINGS), 'values', 'onlyFor']);
    const profile = writeValues({ ...kept, id: existing?.id ?? uuidv4(), mode, name, description, ...(onlyFor.length ? { onlyFor } : {}) }, values);
    const parent = stackOn ? [withStacked(stackOn, profile.id)] : [];
    await commit(existing ? [profile, ...parent] : parent, existing ? [] : [profile]);
    return profile.id;
}

/**
 * @param {string} profileId Profile that gets another one on top
 * @param {string} stackedId Profile to put on top
 * @param {Partial<StackedProfile>} [more] More about this place in the stack
 * @returns {any} Changed copy of the profile
 */
function withStacked(profileId, stackedId, more = {}) {
    const draft = structuredClone(getCompletionProfile(profileId));
    if (findCycle(getProfiles(), profileId, stackedId, 'stack')) throw new Error(t`A profile cannot be on top of itself.`);
    draft.stack = [...(draft.stack ?? []), { id: uuidv4(), profileId: stackedId, ...more }];
    return draft;
}

/**
 * Saves a profile on top of another one.
 * @param {string} profileId Profile that gets another one on top
 * @param {string} stackedId Completion or adaptive profile to put on top
 * @returns {Promise<Undo>} Takes it back
 */
export async function addToStack(profileId, stackedId) {
    assertStackable(stackedId);
    return await commit([withStacked(profileId, stackedId)]);
}

/**
 * Finds a place in a saved stack or in what is on top for now. What a stacked profile brings along belongs to that profile, so it has no place of its own here.
 * @param {string} path Path of an entry
 * @returns {{ownerId: string, linkId: string, isLive: boolean}} Place
 */
function readPath(path) {
    const [ownerId, linkId, ...rest] = path.split('/');
    const isLive = ownerId === LIVE;
    const stack = isLive ? getLiveLayers().stack : getCompletionProfile(ownerId).stack;
    if (rest.length || !stack?.some(link => link.id === linkId)) throw new Error(t`This place in the stack does not exist anymore.`);
    return { ownerId, linkId, isLive };
}

/**
 * Changes a saved stack, or what is on top for now. An empty saved stack is left out, so that the profile looks like one that never had a stack.
 * @param {string} ownerId Profile, or `LIVE`
 * @param {(stack: StackedProfile[]) => StackedProfile[]} change Gets a copy and returns the new stack
 * @returns {Promise<Undo>} Takes it back
 */
async function changeStack(ownerId, change) {
    if (ownerId === LIVE) {
        const undo = changeLive(next => { next.stack = change(next.stack); });
        return async () => undo();
    }
    const draft = structuredClone(getCompletionProfile(ownerId));
    draft.stack = change(draft.stack);
    if (!draft.stack.length) delete draft.stack;
    return await commit([draft]);
}

/**
 * Saves whether a stacked profile is on when the stack is loaded.
 * @param {string} path Place in a saved stack
 * @param {boolean} enabled Whether it is on
 * @returns {Promise<Undo>} Takes it back
 */
export async function saveEnabled(path, enabled) {
    const { ownerId, linkId } = readPath(path);
    return await changeStack(ownerId, stack => stack.map(link => link.id === linkId ? { ...lodash.omit(link, 'enabled'), ...(enabled ? {} : { enabled }) } : link));
}

/**
 * Saves a profile that is on top only for now into the stack of the selected profile. Whether it is on, and what was chosen by hand, stays as it is.
 * @param {string} path Place on top for now
 * @returns {Promise<Undo>} Takes it back
 */
export async function keepEntry(path) {
    const { linkId, isLive } = readPath(path);
    const selectedId = getSelectedId();
    if (!isLive || !selectedId) throw new Error(t`Select a profile to keep this in its stack.`);
    const { profileId, ...more } = getLiveLayers().stack.find(link => link.id === linkId);
    const undoSave = await commit([withStacked(selectedId, profileId, more)]);
    const moveKeys = (byPath) => lodash.mapKeys(byPath, (_, key) => key === path || key.startsWith(`${path}/`) ? selectedId + key.slice(LIVE.length) : key);
    const undoLive = changeLive(next => {
        next.stack = next.stack.filter(link => link.id !== linkId);
        next.enabled = moveKeys(next.enabled);
        next.choices = moveKeys(next.choices);
    });
    return async () => {
        await undoSave();
        undoLive();
    };
}

/**
 * Takes a profile out of a stack. The profile itself stays.
 * @param {string} path Place in a saved stack, or on top for now
 * @returns {Promise<Undo>} Takes it back
 */
export async function removeEntry(path) {
    const { ownerId, linkId } = readPath(path);
    return await changeStack(ownerId, stack => stack.filter(link => link.id !== linkId));
}

/**
 * Moves a profile in its stack.
 * @param {string} path Place in a saved stack, or on top for now
 * @param {number} offset How many places higher, or lower if it is negative
 * @returns {Promise<Undo>} Takes it back
 */
export async function moveEntry(path, offset) {
    const { ownerId, linkId } = readPath(path);
    return await changeStack(ownerId, stack => {
        const from = stack.findIndex(link => link.id === linkId);
        const [link] = stack.splice(from, 1);
        stack.splice(Math.max(0, from + offset), 0, link);
        return stack;
    });
}

/**
 * @param {any[]} profiles All profiles
 * @param {string} profileId Completion profile
 * @returns {Record<string, any>} Every setting that is set or cleared when it is loaded with everything that belongs to it
 */
function getLoadedSettings(profiles, profileId) {
    const { profile } = resolveComposition({ profiles, profileId });
    const settings = { ...profile, ...profile.values };
    const unit = profile['custom-connection'];
    if (unit?.settings) {
        // Older profiles may have these only in the unit
        for (const [key, field] of Object.entries(CUSTOM_CONNECTION_FIELDS)) settings[key] ??= unit.settings[field];
    }
    return lodash.pickBy(lodash.pick(settings, Object.keys(PROFILE_SETTINGS)), (_, key) => getSettingEffect(settings, key) !== 'keep');
}

/**
 * @param {any} profile Completion profile
 * @returns {Record<string, any>} Its connection, wherever it comes from, without its stack and other settings
 */
function getConnection(profile) {
    const profiles = getProfiles().map(x => x === profile ? lodash.omit(profile, ['stack']) : x);
    return structuredClone(lodash.pick(getLoadedSettings(profiles, profile.id), [...CONNECTION_KEYS, ...FREE_KEYS]));
}

/**
 * @param {any} profile Completion profile
 * @param {string} sharedId Profile whose connection it should use
 * @returns {any} Changed copy
 */
function withSharedConnection(profile, sharedId) {
    const shared = getCompletionProfile(sharedId);
    if (findCycle(getProfiles(), profile.id, sharedId, 'connection')) throw new Error(t`A profile cannot use its own connection.`);
    if (getProfileMode(shared) !== getProfileMode(profile)) throw new Error(t`Both profiles need the same type of API.`);
    const current = getConnection(profile);
    const next = getConnection(shared);
    if (!next.api && !next['custom-connection']) throw new Error(t`"${shared.name}" has no connection that could be shared.`);

    // A model belongs to its server
    const isSameServer = current.api === next.api && current['api-url'] === next['api-url'];
    return {
        ...lodash.omit(structuredClone(profile), [...CONNECTION_KEYS, ...FREE_KEYS]),
        ...(isSameServer ? lodash.pick(current, FREE_KEYS) : {}),
        connectionProfileId: sharedId,
        // Otherwise updating the profile from the current setup would give it a connection of its own again
        exclude: lodash.union(profile.exclude, lodash.intersection(CONNECTION_KEYS, getModeKeys(profile))),
    };
}

/**
 * Lets a profile use the connection of another one instead of its own. Its model stays if both use the same server.
 * @param {string} profileId Profile to change
 * @param {string} sharedId Profile whose connection it should use. Empty: its own copy of the connection it has now.
 * @returns {Promise<Undo>} Takes it back
 */
export async function setSharedConnection(profileId, sharedId) {
    const profile = getCompletionProfile(profileId);
    if (sharedId) return await commit([withSharedConnection(profile, sharedId)]);

    const connection = getConnection(profile);
    const exclude = lodash.difference(profile.exclude, connection['custom-connection'] ? [...CONNECTION_KEYS, ...FREE_KEYS] : Object.keys(connection));
    return await commit([{ ...lodash.omit(structuredClone(profile), ['connectionProfileId']), ...connection, exclude }]);
}

/**
 * Lets several profiles use the connection of the first one. Refuses if any profile would be loaded differently afterwards.
 * @param {string[]} profileIds Profiles
 * @returns {Promise<Undo>} Takes it back
 */
export async function shareConnection(profileIds) {
    const [ownerId, ...userIds] = profileIds;
    const drafts = userIds.map(id => withSharedConnection(getCompletionProfile(id), ownerId));
    const before = getProfiles();
    const after = before.map(profile => drafts.find(draft => draft.id === profile.id) ?? profile);
    // The list of models is only a copy of what the server offered last
    const getComparable = (profiles, id) => lodash.omit(getLoadedSettings(profiles, id), 'custom-connection.models');
    const changed = before.filter(isCompletionProfile).find(({ id }) => !lodash.isEqual(getComparable(before, id), getComparable(after, id)));
    if (changed) throw new Error(t`This would change how "${changed.name}" is loaded, so nothing was shared.`);
    return await commitSuggestion({ type: 'connection', count: profileIds.length }, drafts);
}

/**
 * Saves what a profile does differently than another one as a partial profile on top of that one. It is off, so nothing changes until the user turns it on.
 * @param {string} baseId Profile that gets the partial profile
 * @param {string} variantId Similar profile. It stays as it is.
 * @returns {Promise<Undo>} Takes it back
 */
export async function addVariantAsPartial(baseId, variantId) {
    const variant = getCompletionProfile(variantId);
    const base = getLoadedSettings(getProfiles(), getCompletionProfile(baseId).id);
    const settings = getLoadedSettings(getProfiles(), variantId);
    if (Object.keys(base).some(key => !Object.hasOwn(settings, key))) {
        throw new Error(t`"${variant.name}" leaves a setting alone that the other profile changes. A partial profile cannot do that.`);
    }
    const partial = writeValues({
        id: uuidv4(),
        mode: getProfileMode(variant),
        name: getUniqueName(t`${variant.name} (partial)`, name => isNameTaken(name)),
        description: variant.description ?? '',
        onlyFor: [baseId],
    }, lodash.pickBy(settings, (value, key) => !lodash.isEqual(value, base[key])));
    return await commitSuggestion({ type: 'variant', count: 1 }, [withStacked(baseId, partial.id, { enabled: false })], [partial]);
}
