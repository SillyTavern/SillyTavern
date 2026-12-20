import { CUSTOM_CONNECTION_FIELDS, CUSTOM_CONNECTION_KEYS, PROFILE_SETTINGS } from '../../connection-profiles/composition.js';
import { isSameValue } from './manager/fields.js';

/**
 * What has to change when other profiles in a stack are used. Loading a change and writing one decided reply both use this.
 * This module has no side effects. It applies nothing, and never changes what it is given.
 */

/** Settings that belong to the API and its server */
const CONNECTION_SETTINGS = Object.freeze([...CUSTOM_CONNECTION_KEYS, 'custom-connection', 'proxy', 'openrouter-providers']);

/** If one of these changes, nothing of the connection before may be used: a key or model would end up at another provider. */
const SERVER_SETTINGS = Object.freeze(['api', 'api-url', 'custom-connection']);

const isGeneration = key => Boolean(PROFILE_SETTINGS[key]?.generation);

/** @typedef {import('../../connection-profiles/composition.js').ResolvedComposition} ResolvedComposition */
/** @typedef {import('../../connection-profiles/composition.js').TemporaryLayers} TemporaryLayers */
/** @typedef {import('./manager/live.js').LiveSetup} LiveSetup */
/** @typedef {{mode: 'cc'|'tc', values?: Record<string, any>, [key: string]: any}} PartialChange Some settings in the form of a profile */

/**
 * @typedef {object} ReplacedSettings What the stack replaced, to go back to when nothing in it sets these anymore
 * @property {'cc'|'tc'} [mode] Mode of the replaced connection
 * @property {Record<string, any>} values Values by setting
 */

/**
 * @param {ResolvedComposition} composition Resolved stack
 * @param {string} key Setting
 * @returns {any} Value in effect. A Custom connection includes the model that another profile sets for it.
 */
function getValue({ fields, profile }, key) {
    if (!fields[key]) return undefined;
    return key === 'custom-connection' ? profile[key] : fields[key].value;
}

/**
 * @param {ResolvedComposition} composition Resolved stack
 * @returns {boolean} Whether it chooses an API
 */
function hasConnection({ fields }) {
    return Boolean(fields.api || fields['custom-connection']);
}

/**
 * @param {ResolvedComposition} before One state of a stack
 * @param {ResolvedComposition} after Other state
 * @returns {Set<string>} Settings that are different
 */
function getChangedSettings(before, after) {
    return new Set(Object.keys(PROFILE_SETTINGS).filter(key =>
        Boolean(before.fields[key]) !== Boolean(after.fields[key]) || !isSameValue(key, getValue(before, key), getValue(after, key))));
}

/**
 * Leaves out the manual changes that an action replaces. The latest action wins: whoever turns on a profile wants its settings.
 * @param {TemporaryLayers} manual What was changed by hand
 * @param {ResolvedComposition} before Stack before the action, without manual changes
 * @param {ResolvedComposition} after Stack after it, without manual changes
 * @returns {TemporaryLayers} Manual changes that stay
 */
export function keepManualChanges(manual, before, after) {
    const isNew = (key) => {
        const [old, field] = [before.fields[key], after.fields[key]];
        return Boolean(field) && ![old, ...(old?.overridden ?? [])].some(x => x?.path === field.path && isSameValue(key, x.value, field.value));
    };
    const isOtherServer = SERVER_SETTINGS.some(isNew);
    const hasOwnServer = SERVER_SETTINGS.some(key => manual.values?.[key] !== undefined);
    const isKept = (key) => {
        // A model of the stack does not fit to a server the user chose
        if (CONNECTION_SETTINGS.includes(key)) return !isOtherServer && (hasOwnServer || !isNew(key));
        return !isNew(key) && !(isGeneration(key) && isNew('preset'));
    };
    return { ...manual, values: Object.fromEntries(Object.entries(manual.values ?? {}).filter(([key]) => isKept(key))) };
}

/**
 * Creates the part of a profile that leads from one state of a stack to another. What stays the same is left out,
 * so that nothing else of the current setup is touched, and the connection only if it has to be.
 * @param {object} input Input. Nothing in it is changed.
 * @param {ResolvedComposition} input.before What is in use
 * @param {ResolvedComposition} input.after What should be in use
 * @param {'cc'|'tc'} input.mode Mode in use
 * @param {ReplacedSettings} [input.replaced] What to go back to
 * @param {Record<string, any>} [input.presetValues] Generation settings of the settings preset in use
 * @returns {PartialChange|null} What to set, or null if nothing changes
 */
export function getStackChange({ before, after, mode, replaced = { values: {} }, presetValues = {} }) {
    const changed = getChangedSettings(before, after);
    if (changed.size === 0) return null;

    const isOtherServer = SERVER_SETTINGS.some(key => changed.has(key));
    const isGoingBack = isOtherServer && !hasConnection(after);
    /** @type {PartialChange} */
    const result = { mode: hasConnection(after) ? after.profile.mode : (isGoingBack && replaced.mode) || mode };
    const isOtherPreset = changed.has('preset') && Boolean(after.fields.preset?.value ?? replaced.values.preset);
    const isOtherMode = result.mode !== mode;

    for (const key of Object.keys(PROFILE_SETTINGS).filter(x => !CONNECTION_SETTINGS.includes(x))) {
        // Another preset or type of API replaces these, so they have to be set again
        const isReplaced = isOtherMode || (isOtherPreset && isGeneration(key));
        if (!changed.has(key) && !(isReplaced && after.fields[key])) continue;
        const previous = isGeneration(key) ? (isOtherPreset ? undefined : replaced.values[key] ?? presetValues[key]) : replaced.values[key];
        const value = after.fields[key] ? after.fields[key].value : previous;
        if (value === undefined) continue;
        if (isGeneration(key)) (result.values ??= {})[key] = value;
        else result[key] = structuredClone(value);
    }

    // A preset can contain a connection
    const isWhole = isOtherServer || isOtherPreset || isOtherMode;
    for (const key of CONNECTION_SETTINGS.filter(x => isWhole || changed.has(x))) {
        // The flat profile also has the parts of a Custom connection
        const value = after.profile[key] ?? (isGoingBack || changed.has(key) ? replaced.values[key] : undefined);
        if (value !== undefined) result[key] = structuredClone(value);
    }
    return Object.keys(result).length > 1 ? result : null;
}

/**
 * Remembers what profiles on top replace, so that turning them off can bring it back.
 * @param {object} input Input. Nothing in it is changed.
 * @param {ResolvedComposition} input.before What is in use. While a profile is being loaded, the profile without its stack.
 * @param {ResolvedComposition} input.after What should be in use
 * @param {LiveSetup} input.setup Setup in use now
 * @param {ReplacedSettings} [input.replaced] What is remembered already
 * @param {boolean} [input.isLoading] Whether the profile is being loaded. The setup still belongs to another one then.
 * @returns {ReplacedSettings} What to remember from now on
 */
export function rememberReplaced({ before, after, setup, replaced = { values: {} }, isLoading = false }) {
    const isOtherPreset = Boolean(after.fields.preset) && !isSameValue('preset', before.fields.preset?.value, after.fields.preset.value);
    const hadConnection = hasConnection(before);
    const isUseless = (key) => isGeneration(key)
        ? isOtherPreset || (isLoading && Boolean(before.fields.preset))
        : CONNECTION_SETTINGS.includes(key) && isLoading && hadConnection;

    /** @type {ReplacedSettings} */
    const result = { values: {} };
    const remember = (key, value) => { if (value !== undefined) result.values[key] = structuredClone(value); };
    // Changed by hand, and then saved as a partial profile: the value from before is the one of the settings preset
    const isAdopted = (key) => !isLoading && isGeneration(key) && !before.fields[key] && setup.presetValues[key] !== undefined
        && isSameValue(key, after.fields[key].value, setup.values[key]);
    Object.keys(after.fields).filter(key => !isUseless(key) && !isAdopted(key)).forEach(key => remember(key, before.fields[key] ? replaced.values[key] : setup.values[key]));
    if (hasConnection(after) && !(isLoading && hadConnection)) {
        // Only all of a connection can be restored
        const source = hadConnection ? replaced : setup;
        if (source.mode) result.mode = source.mode;
        CONNECTION_SETTINGS.forEach(key => remember(key, source.values[key]));
    }
    return result;
}

/**
 * Finds what the last profile has to give back before another one is loaded. Selecting the same preset again does not set its values again,
 * so a temperature of a stacked profile would otherwise stay in use with a profile that knows nothing about it.
 * What the user changed by hand stays, as always when a profile is loaded.
 * @param {object} input Input. Nothing in it is changed.
 * @param {ResolvedComposition} input.before What is in use
 * @param {ResolvedComposition} input.after What is loaded next
 * @param {LiveSetup} input.setup Setup in use now
 * @param {ReplacedSettings} input.replaced What the stack in use replaced
 * @returns {Record<string, any>} Values to set, by setting
 */
export function getReleasedSettings({ before, after, setup, replaced }) {
    const rootId = before.entries.find(x => x.kind === 'profile')?.path;
    const isOtherPreset = Boolean(after.fields.preset) && !isSameValue('preset', after.fields.preset.value, setup.values.preset);
    /** @type {Record<string, any>} */
    const released = {};
    for (const [key, { value, path }] of Object.entries(before.fields)) {
        if (after.fields[key] || CONNECTION_SETTINGS.includes(key) || !isSameValue(key, value, setup.values[key])) continue;
        // The other own settings of a profile stay in use until something else sets them
        if (isGeneration(key) ? isOtherPreset : path === rootId) continue;
        const previous = replaced.values[key] ?? setup.presetValues[key];
        if (previous !== undefined) released[key] = structuredClone(previous);
    }
    return released;
}

/**
 * @param {Record<string, any>} loaded Connection that was loaded
 * @param {Record<string, any>} current Connection in use
 * @returns {boolean} Whether they use different servers. Another model on the same server does not count.
 */
function isOtherServer(loaded, current) {
    const getUnit = ({ 'custom-connection': unit }) => {
        if (!unit?.settings) return null;
        const free = Object.fromEntries(Object.values(CUSTOM_CONNECTION_FIELDS).map(field => [field, null]));
        // The list of models is only a copy of what the server offered last
        return { ...unit, models: null, settings: { ...unit.settings, ...free } };
    };
    if (getUnit(loaded)) return !isSameValue('custom-connection', getUnit(loaded), getUnit(current));
    return ['api', 'api-url'].some(key => loaded[key] && !isSameValue(key, loaded[key], current[key]));
}

/**
 * Decides what is saved when the selected profile is updated from the current setup. What comes from another profile stays there:
 * a change of it would have no effect, because the other profile sets it again at the next loading.
 * @param {object} input Input. Nothing in it is changed.
 * @param {any} input.saved Profile as it was saved
 * @param {any} input.read The same profile with the settings of the current setup
 * @param {LiveSetup} input.setup Current setup
 * @param {ResolvedComposition} input.composition What was loaded
 * @returns {{profile: any, skipped: {key: string, path: string}[]}} Profile to save, and changes that only the profile at this path could save
 */
export function separateOwnSettings({ saved, read, setup, composition }) {
    const { fields, profile: loaded } = composition;
    const result = structuredClone(read);
    /** @type {{key: string, path: string}[]} */
    const skipped = [];
    if (saved.mode !== read.mode) return { profile: result, skipped };

    const keepSaved = (key) => {
        if (saved[key] === undefined) delete result[key];
        else result[key] = structuredClone(saved[key]);
    };
    const serverPath = (fields.api ?? fields['custom-connection'])?.path;
    const isServerElsewhere = serverPath !== undefined && serverPath !== saved.id;
    if (isServerElsewhere) {
        CONNECTION_SETTINGS.forEach(keepSaved);
        if (isOtherServer(loaded, setup.values)) skipped.push({ key: 'api', path: serverPath });
    }

    for (const [key, { value, path }] of Object.entries(fields)) {
        const field = CUSTOM_CONNECTION_FIELDS[key];
        if (CONNECTION_SETTINGS.includes(key) && !field) continue;
        const current = setup.values[key];
        const isChanged = current !== undefined && !isSameValue(key, value, current);
        // A model of the shared connection becomes an own one when it is changed
        const isOnTop = path !== saved.id && !path.startsWith(`${saved.id}/connection`);
        if (isOnTop) {
            if (!isGeneration(key)) keepSaved(key);
            const unit = result['custom-connection']?.settings;
            if (unit && field) unit[field] = saved['custom-connection']?.settings?.[field] ?? saved[key] ?? '';
            if (isChanged && !skipped.some(x => x.path === path && x.key === 'api')) skipped.push({ key, path });
        } else if (isChanged && isGeneration(key)) {
            (result.values ??= {})[key] = current;
        }
    }

    if (isServerElsewhere && !skipped.some(x => x.key === 'api')) {
        for (const [key, field] of Object.entries(CUSTOM_CONNECTION_FIELDS)) {
            const path = fields[key]?.path;
            if (path && path !== saved.id && !path.startsWith(`${saved.id}/connection`)) continue;
            const used = loaded['custom-connection']?.settings?.[field] ?? loaded[key];
            if (setup.values[key] !== undefined && !isSameValue(key, used, setup.values[key])) result[key] = setup.values[key];
        }
    }
    return { profile: result, skipped };
}
