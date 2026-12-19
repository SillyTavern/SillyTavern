import { amount_gen, main_api, online_status } from '../../../../script.js';
import { kai_settings } from '../../../kai-settings.js';
import { nai_settings } from '../../../nai-settings.js';
import { captureCurrentCustomConnection, oai_settings } from '../../../openai.js';
import { getPresetManager } from '../../../preset-manager.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
import { textgenerationwebui_settings as textgen_settings } from '../../../textgen-settings.js';
import { isDecisionModelsEnabled } from '../../decision-models/settings.js';
import { getField, getLiveChanges, getProfileFields, isSameValue, SETUP_FIELDS } from './fields.js';

/**
 * The setup that is in use right now. Everything is read from and written to the controls and commands
 * that already exist, so there is no second copy of the current settings.
 */

/**
 * @typedef {object} GenerationControl
 * @property {string} selector The existing control of the setting
 * @property {() => any} get Reads the current value
 * @property {string} [preset] Key of the value in a settings preset, if presets save it
 * @property {string} [event] Event the control listens to
 */

/** @type {Record<string, Record<string, GenerationControl>>} Controls by main API and field key */
const GENERATION_CONTROLS = {
    openai: {
        'temperature': { selector: '#temp_openai', preset: 'temperature', get: () => oai_settings.temp_openai },
        'top-p': { selector: '#top_p_openai', preset: 'top_p', get: () => oai_settings.top_p_openai },
        'reasoning-effort': { selector: '#openai_reasoning_effort', preset: 'reasoning_effort', get: () => oai_settings.reasoning_effort },
        'response-length': { selector: '#openai_max_tokens', preset: 'openai_max_tokens', get: () => oai_settings.openai_max_tokens },
        'streaming': { selector: '#stream_toggle', preset: 'stream_openai', get: () => oai_settings.stream_openai, event: 'change' },
        'function-calling': { selector: '#openai_function_calling', preset: 'function_calling', get: () => oai_settings.function_calling },
        'web-search': { selector: '#openai_enable_web_search', preset: 'enable_web_search', get: () => oai_settings.enable_web_search },
    },
    textgenerationwebui: {
        'temperature': { selector: '#temp_textgenerationwebui', preset: 'temp', get: () => textgen_settings.temp },
        'top-p': { selector: '#top_p_textgenerationwebui', preset: 'top_p', get: () => textgen_settings.top_p },
        'response-length': { selector: '#amount_gen', preset: 'genamt', get: () => amount_gen },
        'streaming': { selector: '#streaming_textgenerationwebui', get: () => textgen_settings.streaming },
    },
    novel: {
        'temperature': { selector: '#temp_novel', preset: 'temperature', get: () => nai_settings.temperature },
        'top-p': { selector: '#top_p_novel', preset: 'top_p', get: () => nai_settings.top_p },
        'response-length': { selector: '#amount_gen', get: () => amount_gen },
    },
    kobold: {
        'temperature': { selector: '#temp', preset: 'temp', get: () => kai_settings.temp },
        'top-p': { selector: '#top_p', preset: 'top_p', get: () => kai_settings.top_p },
        'response-length': { selector: '#amount_gen', preset: 'genamt', get: () => amount_gen },
    },
};

/**
 * @returns {Record<string, GenerationControl>} Generation controls of the current API
 */
function getGenerationControls() {
    return GENERATION_CONTROLS[main_api === 'koboldhorde' ? 'kobold' : main_api] ?? {};
}

/**
 * Whether the current provider shows this control. Providers hide the settings they do not support.
 * @param {GenerationControl} control Generation control
 * @returns {boolean} Whether the setting has an effect now
 */
function isControlAvailable(control) {
    const element = document.querySelector(control.selector);
    const block = element?.closest('[data-source], [data-tg-type], [data-tg-samplers]');
    return Boolean(element) && !(block instanceof HTMLElement && block.style.display === 'none');
}

/**
 * Runs one of the commands that profiles are made of.
 * @param {string} command Command name
 * @param {string} [value] New value, or nothing to read the current one
 * @param {object} [args] Named arguments
 * @returns {Promise<any>} Result of the command
 */
async function runSettingCommand(command, value = '', args = {}) {
    return SlashCommandParser.commands[command].callback({ quiet: 'true', ...args }, value);
}

/**
 * @typedef {object} LiveSetup
 * @property {'cc'|'tc'} mode Profile mode that fits the current API
 * @property {string} mainApi The current main API
 * @property {string} status Online status: a model name, or 'no_connection'
 * @property {Record<string, any>} values Current values by field key. Settings that do not apply are missing.
 * @property {Record<string, any>} presetValues Values the selected settings preset was saved with, by field key
 */

/**
 * Reads the setup in use. Changes nothing.
 * @returns {Promise<LiveSetup>} Current setup
 */
export async function readLiveSetup() {
    const mode = main_api === 'openai' ? 'cc' : 'tc';
    const source = mode === 'cc' ? oai_settings.chat_completion_source : '';
    /** @type {Record<string, any>} */
    const values = {};

    for (const { key, modes, generation } of SETUP_FIELDS) {
        if (generation || !modes.includes(mode)) continue;
        if (key === 'custom-connection' && source !== 'custom') continue;
        if (key === 'openrouter-providers' && source !== 'openrouter') continue;
        if (key === 'decision-profile' && !isDecisionModelsEnabled()) continue;
        // While the page loads, some extensions have not added their commands yet
        if (key !== 'custom-connection' && !SlashCommandParser.commands[key]) continue;
        try {
            values[key] = key === 'custom-connection' ? captureCurrentCustomConnection() : await runSettingCommand(key, '', key === 'decision-profile' ? { return: 'id' } : {});
        } catch (error) {
            console.warn(`Could not read the current value of ${key}`, error);
        }
    }

    /** @type {Record<string, any>} */
    const presetValues = {};
    const preset = findPreset(values.preset);
    for (const [key, control] of Object.entries(getGenerationControls())) {
        if (!isControlAvailable(control)) continue;
        values[key] = control.get();
        if (control.preset && preset?.[control.preset] !== undefined) {
            presetValues[key] = preset[control.preset];
        }
    }

    return { mode, mainApi: main_api, status: online_status, values, presetValues };
}

/**
 * @param {string} name Preset name
 * @returns {Record<string, any>|undefined} Saved settings preset of the current API
 */
function findPreset(name) {
    const manager = name ? getPresetManager() : null;
    // Asking for a preset that does not exist logs an error. The settings of the KoboldAI window are listed, but never saved.
    return manager?.getAllPresets().includes(name) && manager.findPreset(name) !== 'gui' ? manager.getCompletionPresetByName(name) : undefined;
}

/**
 * @param {import('./operations.js').ProfileOperations} operations What this version can do
 * @returns {Record<string, any>|undefined} What was loaded from the selected profile: with its stack, if this version loads that
 */
export function getLoadedSetup(operations) {
    const id = operations.getSelectedId();
    const profile = operations.list().find(x => x.id === id);
    return profile && operations.resolve && operations.setEnabled ? operations.resolve(id).profile : profile;
}

/**
 * The generation settings that are expected without manual changes: those of the profile, then those of the settings preset.
 * @param {Record<string, any>} profile Profile that was loaded, together with its stack
 * @param {LiveSetup} live Current setup
 * @returns {Record<string, {value: any, isPreset: boolean}>} Expected values by field key
 */
export function getExpectedGeneration(profile, live) {
    const fields = SETUP_FIELDS.filter(({ key, generation }) => generation && live.values[key] !== undefined);
    return Object.fromEntries(fields
        .map(({ key }) => [key, { value: profile?.values?.[key] ?? live.presetValues[key], isPreset: !Object.hasOwn(profile?.values ?? {}, key) }])
        .filter(([, { value }]) => value !== undefined && value !== null));
}

/**
 * Where the current setup differs from what was loaded. Settings that the profile leaves alone never differ.
 * @param {Record<string, any>|undefined} profile Profile that was loaded, together with its stack. Without one, only the settings preset counts.
 * @param {LiveSetup} live Current setup
 * @returns {{key: string, saved: any, live: any}[]} Changed settings
 */
export function getManualChanges(profile, live) {
    const generation = Object.entries(getExpectedGeneration(profile, live))
        .filter(([key, { value }]) => !isSameValue(key, value, live.values[key]))
        .map(([key, { value }]) => ({ key, saved: value, live: live.values[key] }));
    return [...(profile ? getLiveChanges(profile, live.values) : []), ...generation];
}

/**
 * What was changed by hand, as a layer on top of everything that was loaded.
 * @param {Record<string, any>} profile Profile that was loaded, together with its stack
 * @param {LiveSetup} live Current setup
 * @returns {import('./operations.js').TemporaryLayers} Layer
 */
export function getManualLayer(profile, live) {
    const values = Object.fromEntries(getManualChanges(profile, live).map(change => [change.key, change.live]));
    if (values.api !== undefined || values['custom-connection'] !== undefined) {
        // Another connection replaces all of the saved one, also where both have the same value
        Object.entries(live.values).filter(([key]) => getField(key).group === 'connection').forEach(([key, value]) => { values[key] = value; });
    }
    return { values, mode: live.mode };
}

/**
 * Changes a generation setting through its existing control.
 * @param {string} key Field key
 * @param {any} value New value
 */
export function setGenerationValue(key, value) {
    const control = getGenerationControls()[key];
    if (!control) {
        throw new Error(`Unknown generation setting: ${key}`);
    }
    const element = $(control.selector);
    if (element.is(':checkbox')) {
        element.prop('checked', Boolean(value));
    } else {
        element.val(value);
    }
    element.trigger(control.event ?? 'input');
}

/**
 * Sets everything back to what the selected profile has saved. What is on top for now is gone then.
 * @param {import('./operations.js').ProfileOperations} operations What can be done with profiles
 */
export async function restoreLoadedSetup(operations) {
    await operations.use(operations.getSelectedId());
    // A settings preset that is already selected is not loaded a second time
    resetGeneration(operations, await readLiveSetup());
}

/**
 * Takes back what was changed by hand. What is on top for now stays, unless the connection or another part of the profile itself was changed.
 * @param {import('./operations.js').ProfileOperations} operations What can be done with profiles
 */
export async function undoManualChanges(operations) {
    const live = await readLiveSetup();
    if (getLiveChanges(getLoadedSetup(operations), live.values).length) {
        await restoreLoadedSetup(operations);
    } else {
        resetGeneration(operations, live);
    }
}

/**
 * @param {import('./operations.js').ProfileOperations} operations What can be done with profiles
 * @param {LiveSetup} live Current setup
 */
function resetGeneration(operations, live) {
    for (const [key, { value }] of Object.entries(getExpectedGeneration(getLoadedSetup(operations), live))) {
        if (!isSameValue(key, value, live.values[key])) setGenerationValue(key, value);
    }
}

/**
 * Sets the generation settings of a profile. Those that the current API or model does not have are left out.
 * @param {Record<string, any>} [values] Values by field key
 */
export function applyGenerationValues(values = {}) {
    for (const [key, value] of Object.entries(values)) {
        const selector = getGenerationControls()[key]?.selector;
        const element = selector ? document.querySelector(selector) : null;
        if (!element || value === undefined || value === null) continue;
        if (element instanceof HTMLSelectElement && !Array.from(element.options).some(x => x.value === String(value))) continue;
        setGenerationValue(key, value);
    }
}

/**
 * The limits and choices of a generation setting, taken from its existing control.
 * @param {string} key Field key
 * @returns {{type: 'toggle'|'number'|'choice', slider?: boolean, min?: string, max?: string, step?: string, choices?: {value: string, label: string}[]}|null} Control description
 */
export function describeGenerationControl(key) {
    const element = document.querySelector(getGenerationControls()[key]?.selector ?? 'none');
    if (element instanceof HTMLSelectElement) {
        return { type: 'choice', choices: Array.from(element.options, option => ({ value: option.value, label: option.text })) };
    }
    if (!(element instanceof HTMLInputElement)) {
        return null;
    }
    return element.type === 'checkbox' ? { type: 'toggle' } : { type: 'number', slider: element.type === 'range', min: element.min, max: element.max, step: element.step };
}

/**
 * Sets a setting back to the value a profile was saved with, the same way loading the profile does.
 * @param {Record<string, any>} profile Connection profile
 * @param {string} key Field key
 */
export async function revertToProfile(profile, key) {
    if (key === 'custom-connection' || !getProfileFields(profile).some(field => field.key === key)) {
        throw new Error(`This setting cannot be changed on its own: ${key}`);
    }
    const value = key === 'prompt-post-processing' && profile[key] === 'none' ? '' : profile[key];
    await runSettingCommand(key, value, value === '' ? { force: 'true' } : {});
}
