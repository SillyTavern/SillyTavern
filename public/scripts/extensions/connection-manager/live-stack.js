import { lodash } from '../../../lib.js';
import { saveSettingsDebounced } from '../../../script.js';
import { PROFILE_SETTINGS, resolveComposition } from '../../connection-profiles/composition.js';
import { getLiveLayers } from '../../connection-profiles/composition-store.js';
import { assertUsable, isComposedProfile } from '../../connection-profiles/resolve.js';
import { extension_settings } from '../../extensions.js';
import { t } from '../../i18n.js';
import { applyGenerationValues, getManualLayer, readLiveSetup } from './manager/live.js';
import { getReleasedSettings, getStackChange, keepManualChanges, rememberReplaced } from './stack-changes.js';

/**
 * Keeps track of what was loaded from the selected profile and its stack, and loads what changes about it.
 * After a reload, the saved stack of the selected profile and what is on top for now count as loaded.
 * What they replaced is saved with the current settings, because only they still have the new values then.
 */

/** @typedef {import('./stack-changes.js').PartialChange} PartialChange */

/**
 * @typedef {object} LoadedStack
 * @property {string|null} profileId Selected profile
 * @property {any[]} profiles All profiles as they were then, because a change of a stack may already be saved when it is loaded
 * @property {import('../../connection-profiles/composition.js').TemporaryLayers} layers What was on top for now
 * @property {import('./stack-changes.js').ReplacedSettings} replaced What the stack replaced
 */

/** @type {LoadedStack|null} */
let loaded = null;

/** @type {{run: (task: () => Promise<void>) => Promise<void>, apply: (change: PartialChange) => Promise<void>}|null} */
let connector = null;

/**
 * Connects this module to the Connection Manager.
 * @param {object} functions Functions of the Connection Manager
 * @param {(task: () => Promise<void>) => Promise<void>} functions.run Runs a task when no profile is being loaded
 * @param {(change: PartialChange) => Promise<void>} functions.apply Applies settings in the form of a profile
 */
export function connectLiveStack(functions) {
    connector = functions;
}

/** @returns {string|null} Id of the selected profile */
function getSelectedId() {
    return extension_settings.connectionManager.selectedProfile ?? null;
}

/**
 * @param {string|null} profileId Selected profile
 * @returns {import('./stack-changes.js').ReplacedSettings} What is saved as replaced for it
 */
function getSavedReplaced(profileId) {
    const saved = extension_settings.connectionManager.replacedSettings;
    return saved?.profileId === profileId && saved.replaced?.values ? structuredClone(saved.replaced) : { values: {} };
}

/**
 * Saves what is replaced. Nothing stays behind when it is not needed anymore, because it can contain request headers.
 * @param {string|null} profileId Selected profile
 * @param {import('./stack-changes.js').ReplacedSettings} replaced What its stack replaced
 */
function saveReplaced(profileId, replaced) {
    const isEmpty = !replaced.mode && Object.keys(replaced.values).length === 0;
    const next = isEmpty ? undefined : { profileId, replaced: structuredClone(replaced) };
    if (lodash.isEqual(extension_settings.connectionManager.replacedSettings, next)) return;
    if (next) extension_settings.connectionManager.replacedSettings = next;
    else delete extension_settings.connectionManager.replacedSettings;
    saveSettingsDebounced();
}

/**
 * Remembers that the selected profile, as it is saved now, is what is in use.
 * @param {import('./stack-changes.js').ReplacedSettings} [replaced] What it replaced. Default: what is known for this profile.
 */
export function markAsLoaded(replaced) {
    const profileId = getSelectedId();
    loaded = {
        profileId,
        profiles: structuredClone(extension_settings.connectionManager.profiles),
        layers: getLiveLayers(),
        replaced: replaced ?? (loaded?.profileId === profileId ? loaded.replaced : getSavedReplaced(profileId)),
    };
    saveReplaced(profileId, loaded.replaced);
}

/**
 * Prepares loading a saved profile with its stack.
 * @param {any} profile Saved completion profile
 * @returns {Promise<{profile: any, replaced: import('./stack-changes.js').ReplacedSettings}>} Flat profile to load, and what its stack replaces
 * @throws {Error} If a part of it is missing or broken. Nothing was changed then.
 */
export async function prepareProfile(profile) {
    const { profiles } = extension_settings.connectionManager;
    const isComposed = isComposedProfile(profile);
    const after = resolveComposition({ profiles, profileId: profile.id });
    if (isComposed) assertUsable(after, profile.name);
    const last = loaded && resolveComposition({ profiles: loaded.profiles, profileId: loaded.profileId, live: loaded.layers });
    const hasStack = isComposed || Boolean(last?.entries.some(x => x.children.length || x.kind === 'stacked')) || Boolean(last?.profile.values);
    if (!hasStack) return { profile, replaced: { values: {} } };

    const setup = await readLiveSetup();
    const released = last ? getReleasedSettings({ before: last, after, setup, replaced: loaded.replaced }) : {};
    const before = resolveComposition({ profiles: profiles.map(x => x.id === profile.id ? { ...x, stack: [] } : x), profileId: profile.id });
    const replaced = rememberReplaced({ before, after, setup: { ...setup, values: { ...setup.values, ...released } }, isLoading: true });
    const isGeneration = key => PROFILE_SETTINGS[key].generation;
    const flat = isComposed ? after.profile : profile;
    return {
        profile: { ...pickBy(released, key => !isGeneration(key)), ...flat, values: { ...pickBy(released, isGeneration), ...flat.values } },
        replaced,
    };
}

/**
 * @param {Record<string, any>} values Values by setting
 * @param {(key: string) => boolean} isPicked Whether a setting is kept
 * @returns {Record<string, any>} Only these
 */
function pickBy(values, isPicked) {
    return Object.fromEntries(Object.entries(values).filter(([key]) => isPicked(key)));
}

/**
 * Loads what changed since the last loading of the selected profile and everything on top of it.
 * Settings that the user changed by hand stay, unless the change is about them.
 * @returns {Promise<void>} Rejects if it fails, and then leaves the settings as they were
 */
export async function loadStack() {
    if (!connector) throw new Error(t`The Connection Manager is not ready yet.`);
    const profileId = getSelectedId();
    await connector.run(async () => {
        if (profileId !== getSelectedId()) throw new Error(t`Another profile was selected in the meantime.`);
        if (loaded?.profileId !== profileId) loaded = null;
        const { profiles } = extension_settings.connectionManager;
        const layers = getLiveLayers();
        const last = loaded ?? { profileId, profiles, layers: {}, replaced: { values: {} } };
        const setup = await readLiveSetup();

        const before = resolveComposition({ profiles: last.profiles, profileId, live: last.layers });
        const after = resolveComposition({ profiles, profileId, live: layers });
        const manual = getManualLayer(before.profile, setup);
        const kept = keepManualChanges(manual, before, after);
        const target = resolveComposition({ profiles, profileId, live: { ...layers, ...kept } });
        assertUsable(target, profiles.find(x => x.id === profileId)?.name ?? t`Current settings`);

        const change = getStackChange({
            before: resolveComposition({ profiles: last.profiles, profileId, live: { ...last.layers, ...manual } }),
            after: target,
            mode: setup.mode,
            replaced: last.replaced,
            presetValues: setup.presetValues,
        });
        if (change) await applyChange(change, setup);
        markAsLoaded(rememberReplaced({ before, after, setup, replaced: last.replaced }));
        saveSettingsDebounced();
    });
}

/**
 * @param {PartialChange} change What to set
 * @param {import('./manager/live.js').LiveSetup} setup Setup in use before
 */
async function applyChange(change, setup) {
    const apply = async (settings) => {
        await connector.apply(settings);
        applyGenerationValues(settings.values);
    };
    try {
        await apply(change);
    } catch (error) {
        const pick = (settings) => Object.fromEntries(Object.keys(settings).filter(key => setup.values[key] !== undefined).map(key => [key, setup.values[key]]));
        try {
            // Another preset replaced all of the values
            await apply({ ...pick(change), mode: setup.mode, values: pick({ ...(change.preset === undefined ? {} : setup.presetValues), ...change.values }) });
        } catch (undoError) {
            console.error('The settings from before could not be restored', undoError);
        }
        throw error;
    }
}
