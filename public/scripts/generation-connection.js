import { CONNECT_API_MAP } from '../script.js';
import { getProfileCustomConnection, resolveLegacyCustomConnection, settingsForCustomRequest, getCustomAuth } from './custom-providers.js';
import { getProfileAdditionalParameters } from './extensions/shared.js';
import { t } from './i18n.js';
import { ADDITIONAL_PARAMETER_FIELDS, chat_completion_sources, createGenerationConnection, getChatCompletionModel, isAudioInliningSupported, isImageInliningSupported, isVideoInliningSupported, migrateChatCompletionSettings, oai_settings, POLLINATIONS_ENDPOINT, proxies, setChatCompletionModel, settingsToUpdate } from './openai.js';
import { power_user } from './power-user.js';
import { getPresetManager } from './preset-manager.js';
import { migrateLegacyPrompts } from './PromptManager.js';
import { getReasoningTemplateByName } from './reasoning.js';
import { getChatCompletionSecretKey, secret_state, SECRET_KEYS } from './secrets.js';
import { ToolManager } from './tool-calling.js';

/**
 * Turns a resolved connection profile into a connection for one reply. It contains everything that selecting the profile would set:
 * the source, model, address, key, preset, prompts and user settings. Nothing is selected for it, and later changes to the profile or preset do not affect it.
 */

/** Setting that the saved address of a profile belongs to, by source */
const URL_SETTINGS = Object.freeze({
    custom: 'custom_url',
    vertexai: 'vertexai_region',
    zai: 'zai_endpoint',
    siliconflow: 'siliconflow_endpoint',
    minimax: 'minimax_endpoint',
    pollinations: 'pollinations_endpoint',
});

/** Where the generation settings of a profile belong, and what their values are */
const GENERATION_SETTINGS = Object.freeze({
    'temperature': ['temp_openai', Number],
    'top-p': ['top_p_openai', Number],
    'reasoning-effort': ['reasoning_effort', String],
    'response-length': ['openai_max_tokens', Number],
    'streaming': ['stream_openai', Boolean],
    'function-calling': ['function_calling', Boolean],
    'web-search': ['enable_web_search', Boolean],
});

/** Scripts and older profiles write this instead of an empty value */
const NONE = 'none';

/**
 * @param {any} profile Saved profile
 * @returns {any|null} Copy of the preset, or null if the profile keeps the current settings
 */
function readPreset(profile) {
    if (!profile.preset) return null;
    const preset = structuredClone(getPresetManager('openai')?.getCompletionPresetByName(profile.preset));
    if (!preset) throw new Error(t`The preset "${profile.preset}" does not exist.`);
    migrateChatCompletionSettings(preset);
    // The default preset gets the current default prompts when it is selected
    if (profile.preset !== 'Default') migrateLegacyPrompts(preset);
    return preset;
}

/**
 * Changes settings like selecting the preset would.
 * @param {ChatCompletionSettings} settings Settings to change
 * @param {any} preset Preset
 * @param {string} name Name of the preset
 */
function applyPreset(settings, preset, name) {
    for (const [key, [, setting, , isConnection]] of Object.entries(settingsToUpdate)) {
        if (isConnection && !settings.bind_preset_to_connection) continue;
        if (key === 'extensions') settings.extensions = preset.extensions || {};
        else if (preset[key] !== undefined) settings[setting] = preset[key];
    }
    settings.preset_settings_openai = name;
}

/**
 * @param {ChatCompletionSettings} settings Settings to change
 * @param {any} profile Saved profile
 */
function applyAdditionalParameters(settings, profile) {
    const { additional_parameters: saved } = getProfileAdditionalParameters(profile);
    if (!saved) return;
    const source = settings.chat_completion_source;
    const values = Object.fromEntries(ADDITIONAL_PARAMETER_FIELDS.map(field => [field, String(saved[field] ?? '')]));
    if (source === chat_completion_sources.CUSTOM) {
        for (const field of ADDITIONAL_PARAMETER_FIELDS) settings[`custom_${field}`] = values[field];
    } else {
        settings.additional_parameters = { ...settings.additional_parameters, [source]: values };
    }
}

/**
 * @param {any} profile Saved profile
 * @returns {Partial<typeof power_user>} User settings the profile changes
 */
function getPowerUserSettings(profile) {
    const result = {};
    if (profile['stop-strings'] !== undefined) result.custom_stopping_strings = profile['stop-strings'];
    if (profile['start-reply-with'] !== undefined) result.user_prompt_bias = profile['start-reply-with'];
    if (profile['reasoning-template']) {
        const { name, prefix, suffix, separator } = getReasoningTemplateByName(profile['reasoning-template']);
        result.reasoning = { ...power_user.reasoning, name, prefix, suffix, separator };
    }
    return result;
}

/**
 * Checks that the key the connection needs is saved. The key itself is only known to the server.
 * @param {ChatCompletionSettings} settings Complete settings
 * @param {string|null} secretId Key the profile names
 */
function checkKey(settings, secretId) {
    const key = getChatCompletionSecretKey(settings);
    const saved = key ? secret_state[key] : null;
    if (secretId) {
        if (!Array.isArray(saved) || !saved.some(x => x.id === secretId)) throw new Error(t`The API key of this connection no longer exists.`);
        return;
    }
    const isKeyless = settings.chat_completion_source === chat_completion_sources.CUSTOM
        || (settings.chat_completion_source === chat_completion_sources.POLLINATIONS && settings.pollinations_endpoint === POLLINATIONS_ENDPOINT.ANONYMOUS);
    if (key && !saved?.length && !isKeyless && !settings.reverse_proxy) throw new Error(t`No API key saved for this connection.`);
}

/**
 * @param {ChatCompletionSettings} settings Settings to change
 * @param {Record<string, any>} [values] Generation settings of a profile
 */
function applyGenerationValues(settings, values = {}) {
    for (const [key, [setting, convert]] of Object.entries(GENERATION_SETTINGS)) {
        if (values[key] !== undefined && values[key] !== null) settings[setting] = convert(values[key]);
    }
}

/**
 * @param {ChatCompletionSettings} settings Settings to change
 * @param {any} profile Resolved profile
 * @param {any} preset Preset of the profile
 * @returns {{settings: ChatCompletionSettings, secretId: string|null}} Settings with its Custom connection, and the key if the connection does not name one itself
 */
function applyCustomConnection(settings, profile, preset) {
    let custom = getProfileCustomConnection(profile);
    if (custom === null) throw new Error(t`The Custom connection is excluded from this profile.`);
    custom ??= resolveLegacyCustomConnection(oai_settings, profile, preset ?? {}, secret_state[SECRET_KEYS.CUSTOM]?.find(x => x.active)?.id ?? null);
    if (!custom) {
        delete settings.custom_provider_state;
        return { settings, secretId: profile['secret-id'] || null };
    }
    const result = settingsForCustomRequest(settings, custom);
    getCustomAuth(result);
    return { settings: result, secretId: null };
}

/**
 * Builds a connection from the current settings and what a profile changes about them.
 * @param {any} profile Resolved profile, or only some settings in the form of one
 * @param {import('./openai.js').GenerationRoute|null} route See `createProfileConnection`
 * @param {boolean} isOtherConnection Whether nothing of the selected connection may be used
 * @returns {import('./openai.js').GenerationConnection} Connection
 */
function buildConnection(profile, route, isOtherConnection) {
    const source = profile.api || isOtherConnection ? getSource(profile) : oai_settings.chat_completion_source;
    const preset = readPreset(profile);
    let settings = structuredClone(oai_settings);
    if (preset) applyPreset(settings, preset, profile.preset);
    settings.chat_completion_source = source;

    const url = profile['api-url'];
    if (url !== undefined && URL_SETTINGS[source]) settings[URL_SETTINGS[source]] = url;
    if (profile.model) setChatCompletionModel(settings, profile.model);
    if (source === chat_completion_sources.OPENROUTER && profile['openrouter-providers']) settings.openrouter_providers = JSON.parse(profile['openrouter-providers']);
    const postProcessing = profile['prompt-post-processing'];
    if (postProcessing !== undefined) settings.custom_prompt_post_processing = postProcessing === NONE ? '' : postProcessing;
    applyAdditionalParameters(settings, profile);
    applyGenerationValues(settings, profile.values);

    if (profile.proxy || isOtherConnection) {
        // Never the proxy of the selected connection: it would get the messages, and its password would go to another server.
        const proxy = profile.proxy ? proxies.find(x => x.name === profile.proxy) : { url: '', password: '' };
        if (!proxy) throw new Error(t`The proxy "${profile.proxy}" does not exist.`);
        settings.reverse_proxy = proxy.url;
        settings.proxy_password = proxy.password;
    }

    let secretId = profile['secret-id'] || null;
    if (source === chat_completion_sources.CUSTOM && (isOtherConnection || profile['custom-connection']?.settings)) {
        ({ settings, secretId } = applyCustomConnection(settings, profile, preset));
    } else if (source !== chat_completion_sources.CUSTOM && source !== chat_completion_sources.OPENROUTER && !getChatCompletionModel(settings)) {
        throw new Error(t`The profile has no model.`);
    }
    checkKey(settings, secretId);
    if (settings.openai_max_context - settings.openai_max_tokens <= 0) throw new Error(t`The response length of the preset must be smaller than the context size.`);

    return createGenerationConnection(settings, { powerUser: getPowerUserSettings(profile), secretId, route });
}

/**
 * @param {any} profile Profile
 * @returns {string} Chat Completion source
 * @throws {Error} If it uses another type of API
 */
function getSource(profile) {
    const api = CONNECT_API_MAP[profile?.api];
    if (api?.selected !== 'openai' || !api.source) throw new Error(t`Only Chat Completion connections can be used here.`);
    return api.source;
}

/**
 * Builds the connection of a completion profile.
 * @param {any} profile Resolved profile. Its stack and shared connection are not read here, see `resolveSavedProfile`.
 * @param {import('./openai.js').GenerationRoute|null} [route] Why this profile is used. It is saved with the message.
 * @returns {import('./openai.js').GenerationConnection} Connection
 * @throws {Error} If the profile cannot write a reply. The message says why.
 */
export function createProfileConnection(profile, route = null) {
    return buildConnection(profile, route, true);
}

/**
 * Builds a connection that is like the selected one, with everything the user changed there, except for some settings.
 * @param {import('./extensions/connection-manager/stack-changes.js').PartialChange} change Settings that are different. With another server, it contains the whole connection.
 * @param {import('./openai.js').GenerationRoute} route Why it is used. It is saved with the message.
 * @returns {import('./openai.js').GenerationConnection} Connection
 * @throws {Error} If it cannot write a reply. The message says why.
 */
export function createChangedConnection(change, route) {
    if (change.mode !== 'cc') throw new Error(t`Only Chat Completion connections can be used here.`);
    const isOtherConnection = Boolean(change['custom-connection']?.settings || change['api-url'] || (change.api && getSource(change) !== oai_settings.chat_completion_source));
    return buildConnection(change, route, isOtherConnection);
}

/**
 * @typedef {object} ConnectionCapabilities What is known about a connection. `null` means that nothing is known, not that it is missing.
 * @property {string} source Chat Completion source
 * @property {string|null} model Model
 * @property {string} preset Preset
 * @property {number} contextTokens Context size, as set in the preset
 * @property {number} responseTokens Response length, as set in the preset
 * @property {boolean} streaming Whether replies are streamed
 * @property {boolean} tools Whether registered tools are offered to the model
 * @property {{image: boolean|null, video: boolean|null, audio: boolean|null}} media Which attached media is sent to the model
 */

/**
 * @param {import('./openai.js').GenerationConnection} connection Connection
 * @returns {ConnectionCapabilities} Capabilities, without an address or key
 */
export function getConnectionCapabilities({ settings }) {
    // Without the list of the source, the checks return undefined.
    const known = value => settings.media_inlining ? value ?? null : false;
    return {
        source: settings.chat_completion_source,
        model: getChatCompletionModel(settings) || null,
        preset: settings.preset_settings_openai,
        contextTokens: Number(settings.openai_max_context),
        responseTokens: Number(settings.openai_max_tokens),
        streaming: !!settings.stream_openai,
        tools: !!ToolManager.isToolCallingSupported(settings),
        media: { image: known(isImageInliningSupported(settings)), video: known(isVideoInliningSupported(settings)), audio: known(isAudioInliningSupported(settings)) },
    };
}
