import { NO_OPTION, PROFILE_SETTINGS } from '../../connection-profiles/composition.js';
import { getLiveLayers } from '../../connection-profiles/composition-store.js';
import { isCompletionProfile } from '../../connection-profiles/model.js';
import { findProfile, isConnectionManagerEnabled } from '../../connection-profiles/store.js';
import { t } from '../../i18n.js';
import { getPresentation } from './manager/library.js';
import { getLoadedSetup, getManualChanges, readLiveSetup } from './manager/live.js';
import { drawerOperations as operations } from './manager/operations.js';

/**
 * Stacks for scripts and other extensions. It uses the same actions as the profile manager, so it also loads what changes about the selected profile.
 *
 * Without `save` and `profile`, a change is only about what is in use now, and is gone when a profile is loaded.
 * Profiles can be given by id or exact name. A place in a stack can also be given by its path, if the same profile is in it more than once.
 */

/**
 * @typedef {object} StackTarget Which stack is changed
 * @property {boolean} [save] Change the saved stack of the selected profile
 * @property {string} [profile] Change the saved stack of this profile
 */

/**
 * One place in a stack, without addresses and keys.
 * @typedef {object} StackEntryInfo
 * @property {string} path Identifies this place
 * @property {string} profileId Profile
 * @property {string} name Name. Empty if the profile is missing.
 * @property {boolean} enabled Whether it is on now
 * @property {boolean} saved False if it is on top only for now
 * @property {string} status `active`, `partial`, `overridden`, `disabled`, `missing` or `incompatible`
 * @property {string[]} settings Settings it has itself
 * @property {{id: string, name: string, chosenBy: 'user'|'fallback', options: {id: string, name: string}[]}} [choice] Only for an adaptive profile: what it stands for until a decision model chooses for a reply
 * @property {StackEntryInfo[]} stack What it brings along
 */

/** @typedef {import('../../connection-profiles/composition.js').CompositionEntry} CompositionEntry */

function assertEnabled() {
    if (!isConnectionManagerEnabled()) throw new Error(t`The Connection Manager is switched off.`);
}

/**
 * @param {string} value Id or exact name
 * @returns {any} Saved profile
 */
function requireProfile(value) {
    const profile = findProfile(String(value ?? '').trim());
    if (!profile) throw new Error(t`There is no connection profile with the name "${value}".`);
    return profile;
}

/**
 * @param {StackTarget} target Which stack
 * @returns {{profileId: string|null, isSaved: boolean}} Profile with the stack, and whether the change is saved
 */
function readTarget({ save = false, profile } = {}) {
    const profileId = profile ? requireProfile(profile).id : operations.getSelectedId() ?? null;
    if (profile && !isCompletionProfile(requireProfile(profile))) throw new Error(t`This kind of profile has no stack.`);
    if (save && !profileId) throw new Error(t`Select a profile to save something in its stack.`);
    return { profileId, isSaved: Boolean(save || profile) };
}

/**
 * @param {CompositionEntry[]} entries Entries
 * @returns {CompositionEntry[]} All places in the stack, also the ones that others bring along
 */
function getPlaces(entries) {
    return entries.flatMap(entry => [...(entry.kind === 'stacked' ? [entry] : []), ...getPlaces(entry.children)]);
}

/** @param {string} path Path */
const isLivePath = path => path.startsWith('live/');

/**
 * @param {string|null} profileId Profile with the stack
 * @param {string} value Path, or id or exact name of a profile
 * @param {(entry: CompositionEntry) => boolean} [isWanted] Which places count
 * @returns {CompositionEntry} Highest place with it
 */
function findPlace(profileId, value, isWanted = () => true) {
    const reference = String(value ?? '').trim();
    if (!reference) throw new Error(t`Enter the name of a profile in the stack.`);
    const places = getPlaces(operations.resolve(profileId).entries);
    const place = places.find(x => x.path === reference)
        ?? places.findLast(x => (x.profileId === reference || x.name === reference) && isWanted(x));
    if (!place) throw new Error(t`"${reference}" is not in the stack.`);
    return place;
}

/**
 * @param {string|null} profileId Profile with the stack
 * @param {string} value Path, or id or exact name of a profile
 * @returns {CompositionEntry} Place in the saved stack of exactly this profile
 */
function findSavedPlace(profileId, value) {
    const place = findPlace(profileId, value, ({ path }) => isOwnPlace(profileId, path));
    if (!isOwnPlace(profileId, place.path)) throw new Error(t`"${place.name}" is not saved in the stack of this profile.`);
    return place;
}

/**
 * @param {string|null} profileId Profile with the stack
 * @param {string} path Path
 * @returns {boolean} Whether it is saved in this stack, and not brought along by another profile
 */
function isOwnPlace(profileId, path) {
    const [ownerId, , ...rest] = path.split('/');
    return ownerId === profileId && !rest.length;
}

/**
 * @param {CompositionEntry} entry Entry
 * @returns {StackEntryInfo} Information without values, because these can contain addresses and references to keys
 */
function toInfo(entry) {
    const { choice } = entry;
    const isOn = getLiveLayers().enabled[entry.path] ?? entry.onByDefault ?? true;
    return {
        path: entry.path,
        profileId: entry.profileId ?? '',
        name: entry.name,
        enabled: entry.status === 'disabled' ? false : isOn,
        saved: !isLivePath(entry.path),
        status: entry.status,
        settings: Object.keys(entry.values),
        ...(choice ? { choice: {
            id: choice.chosenId,
            name: choice.options.find(x => x.profileId === choice.chosenId)?.name ?? '',
            chosenBy: choice.chosenBy === 'live' ? /** @type {const} */ ('user') : /** @type {const} */ ('fallback'),
            options: choice.options.map(x => ({ id: x.profileId, name: x.name })),
        } } : {}),
        stack: entry.children.flatMap(x => x.kind === 'stacked' ? [toInfo(x)] : x.kind === 'option' ? x.children.filter(y => y.kind === 'stacked').map(toInfo) : []),
    };
}

/**
 * Lists a stack from lowest to highest. The highest one wins.
 * @param {string} [profile] Profile. Default: the selected one, with what is on top only for now.
 * @returns {StackEntryInfo[]} Places in the stack
 */
export function getStack(profile) {
    const { profileId } = readTarget({ profile });
    return operations.resolve(profileId).entries.flatMap(x => x.kind === 'stacked' ? [toInfo(x)] : x.kind === 'profile' ? x.children.filter(y => y.kind === 'stacked').map(toInfo) : []);
}

/**
 * Puts a profile on top. One that is already there is turned on instead. Saving one that is on top for now moves it into the saved stack.
 * @param {string} stacked Completion or adaptive profile
 * @param {StackTarget} [target] Which stack
 * @returns {Promise<StackEntryInfo[]>} The stack afterwards
 */
export async function addToProfileStack(stacked, target = {}) {
    assertEnabled();
    const { id } = requireProfile(stacked);
    const { profileId, isSaved } = readTarget(target);
    const places = getStack(target.profile).filter(x => x.profileId === id);
    const live = places.findLast(x => !x.saved);
    const own = places.findLast(x => x.saved);

    if (!isSaved) {
        if (!live && !own) await operations.stackForNow(id);
        else if (!(live ?? own).enabled) await operations.setEnabled((live ?? own).path, true);
    } else if (own) {
        await setStackedEnabled(own.path, true, target);
    } else if (live) {
        await operations.keepEntry(live.path);
    } else {
        await operations.stack(profileId, id);
    }
    return getStack(target.profile);
}

/**
 * Takes a profile out of a stack. The profile itself stays.
 * @param {string} stacked Place in the stack
 * @param {StackTarget} [target] Which stack
 * @returns {Promise<StackEntryInfo[]>} The stack afterwards
 */
export async function removeFromProfileStack(stacked, target = {}) {
    assertEnabled();
    const { profileId, isSaved } = readTarget(target);
    const place = isSaved ? findSavedPlace(profileId, stacked) : findPlace(profileId, stacked, x => isLivePath(x.path));
    if (!isSaved && !isLivePath(place.path)) throw new Error(t`"${place.name}" is saved in the stack. Turn it off, or remove it there.`);
    await operations.removeEntry(place.path);
    return getStack(target.profile);
}

/**
 * Turns a profile in a stack on or off.
 * @param {string} stacked Place in the stack
 * @param {boolean|null} enabled Whether it is on. Null: the opposite of now.
 * @param {StackTarget} [target] Which stack
 * @returns {Promise<boolean>} Whether it is on now
 */
export async function setStackedEnabled(stacked, enabled, target = {}) {
    assertEnabled();
    const { profileId, isSaved } = readTarget(target);
    const place = isSaved ? findSavedPlace(profileId, stacked) : findPlace(profileId, stacked);
    const isOn = () => getLiveLayers().enabled[place.path] ?? findPlace(profileId, place.path).onByDefault ?? true;
    const next = enabled ?? !(isSaved ? place.onByDefault ?? true : isOn());
    if (isSaved) await operations.saveEnabled(place.path, next);
    // What was turned on or off for now would otherwise still win
    if (profileId === (operations.getSelectedId() ?? null) && isOn() !== next) await operations.setEnabled(place.path, next);
    return next;
}

/**
 * Chooses what an adaptive profile in the stack in use stands for. It is not asked anymore then.
 * @param {string} stacked Place in the stack. Empty: the only adaptive profile in it.
 * @param {string|null} choice Candidate by id or exact name, `none` for none of them, or null to let the decision model choose for each reply again
 * @returns {Promise<StackEntryInfo['choice']>} What it stands for now
 */
export async function chooseInProfileStack(stacked, choice) {
    assertEnabled();
    const place = findAdaptivePlace(stacked);
    const option = place.choice.options.find(x => x.profileId === choice || x.name === choice);
    if (choice && choice !== NO_OPTION && !option) throw new Error(t`"${choice}" is not one of the options of "${place.name}".`);
    await operations.setChoice(place.path, option?.profileId ?? choice ?? '');
    return getStackChoice(place.path);
}

/**
 * @param {string} [stacked] Place in the stack in use. Empty: the only adaptive profile in it.
 * @returns {StackEntryInfo['choice']} What it stands for now
 */
export function getStackChoice(stacked = '') {
    return toInfo(findAdaptivePlace(stacked)).choice;
}

/**
 * @param {string} stacked Place in the stack in use
 * @returns {CompositionEntry} Place of an adaptive profile
 */
function findAdaptivePlace(stacked) {
    const profileId = operations.getSelectedId() ?? null;
    const adaptive = getPlaces(operations.resolve(profileId).entries).filter(x => x.choice);
    if (!String(stacked ?? '').trim()) {
        if (adaptive.length !== 1) throw new Error(adaptive.length ? t`There are several adaptive profiles in the stack. Name one of them.` : t`There is no adaptive profile in the stack.`);
        return adaptive[0];
    }
    const place = findPlace(profileId, stacked, x => Boolean(x.choice));
    if (!place.choice) throw new Error(t`"${place.name}" is not an adaptive profile.`);
    return place;
}

/**
 * Moves a profile in its stack.
 * @param {string} stacked Place in the stack
 * @param {number} offset How many places higher, or lower if it is negative
 * @param {StackTarget} [target] Which stack
 * @returns {Promise<StackEntryInfo[]>} The stack afterwards
 */
export async function moveInProfileStack(stacked, offset, target = {}) {
    assertEnabled();
    if (!Number.isInteger(offset)) throw new Error(t`Enter a whole number of places.`);
    const { profileId, isSaved } = readTarget(target);
    const place = isSaved ? findSavedPlace(profileId, stacked) : findPlace(profileId, stacked, x => isLivePath(x.path));
    if (!isSaved && !isLivePath(place.path)) throw new Error(t`"${place.name}" is saved in the stack, so its order can only be changed there.`);
    await operations.moveEntry(place.path, offset);
    return getStack(target.profile);
}

/**
 * Creates a partial profile, which has only a few settings, or changes one. A profile with a connection is never replaced.
 * @param {object} input Input
 * @param {string} input.name Name. A partial profile with this name is changed.
 * @param {Record<string, any>} [input.values] Settings with their values
 * @param {string[]} [input.settings] Settings whose value is taken from what is in use
 * @param {string} [input.description] When to use it. Default: the one it has.
 * @param {string[]} [input.onlyFor] Profiles on which it is offered. Default: the ones it has, or all.
 * @returns {Promise<string>} Id of the profile. Without `values` and `settings`, it has the settings that differ from the selected profile.
 */
export async function savePartialProfile({ name, values, settings, description, onlyFor }) {
    assertEnabled();
    const title = String(name ?? '').trim();
    const existing = findProfile(title);
    if (existing && getPresentation(existing) !== 'partial') throw new Error(t`A profile with the same name already exists.`);

    const live = await readLiveSetup();
    const wanted = settings ?? (values ? [] : getManualChanges(getLoadedSetup(operations), live).map(x => x.key));
    const result = { ...Object.fromEntries(wanted.map(key => [key, live.values[key]])), ...values };
    const wrong = Object.keys(result).find(key => !PROFILE_SETTINGS[key]?.modes.includes(live.mode) || result[key] === undefined);
    if (wrong) throw new Error(t`The setting "${wrong}" cannot be saved for the current API.`);
    if (!Object.keys(result).length) throw new Error(t`No settings were changed, so there is nothing to save.`);
    return await operations.savePartial({
        id: existing?.id,
        name: existing?.name ?? title,
        description: description ?? existing?.description ?? '',
        values: result,
        mode: live.mode,
        onlyFor: onlyFor?.map(x => requireProfile(x).id) ?? existing?.onlyFor ?? [],
    });
}

/**
 * @param {string} [profile] Profile. Default: the selected one.
 * @returns {string} Id of the profile whose connection it uses, or empty if it has its own
 */
export function getSharedConnection(profile) {
    const { profileId } = readTarget({ profile });
    return operations.list().find(x => x.id === profileId)?.connectionProfileId ?? '';
}

/**
 * Lets a profile use the connection of another one, and saves that.
 * @param {string|null} shared Profile with the connection. Null: its own copy of the connection it has now.
 * @param {string} [profile] Profile to change. Default: the selected one.
 * @returns {Promise<void>}
 */
export async function setSharedConnection(shared, profile) {
    assertEnabled();
    const { profileId } = readTarget({ save: true, profile });
    if (!shared && !getSharedConnection(profileId)) return;
    await operations.setConnection(profileId, shared ? requireProfile(shared).id : '');
}
