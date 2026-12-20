import { DOMPurify, Fuse } from '../../../lib.js';

import { activateSendButtons, cancelStatusCheck, deactivateSendButtons, event_types, eventSource, main_api, online_status, resultCheckStatus, saveSettingsDebounced } from '../../../script.js';
import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../extensions.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { SlashCommandAbortController } from '../../slash-commands/SlashCommandAbortController.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandDebugController } from '../../slash-commands/SlashCommandDebugController.js';
import { enumTypes, SlashCommandEnumValue } from '../../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandClosure } from '../../slash-commands/SlashCommandClosure.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { SlashCommandScope } from '../../slash-commands/SlashCommandScope.js';
import { collapseSpaces, escapeHtml, getUniqueName, isFalseBoolean, isTrueBoolean, uuidv4, waitUntilCondition } from '../../utils.js';
import { t } from '../../i18n.js';
import { getSecretLabelById } from '../../secrets.js';
import { performFuzzySearch } from '/scripts/power-user.js';
import { StreamingDisplay } from '/scripts/streaming-display.js';
import { ConnectionManagerRequestService } from '../shared.js';
import { formatReasoning } from '/scripts/reasoning.js';
import { beginCustomConnectionTransition, captureCurrentCustomConnection, commitCustomConnection, connectChatCompletion, oai_settings, restoreCustomConnection, refreshCustomConnection, settingsToUpdate } from '../../openai.js';
import { CUSTOM_CONNECTION_FIELDS, getCustomProvider, getProfileCustomConnection, resolveLegacyCustomConnection } from '../../custom-providers.js';
import { getPresetManager } from '../../preset-manager.js';
import { findToolsProfile } from '../../tools-profiles.js';
import { getProfileKind, isCompletionProfile, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { getProfileById } from '../../connection-profiles/store.js';
import { resolveComposition } from '../../connection-profiles/composition.js';
import { clearLiveLayers, getLiveLayers } from '../../connection-profiles/composition-store.js';
import { isComposedProfile } from '../../connection-profiles/resolve.js';
import { connectLiveStack, markAsLoaded, prepareProfile } from './live-stack.js';
import { initProfileCommands } from '../../connection-profiles/commands.js';
import { initStackCommands } from './stack-commands.js';
import { mountProfileManager } from './manager/drawer.js';
import { getField } from './manager/fields.js';
import { applyGenerationValues, readLiveSetup } from './manager/live.js';
import { separateOwnSettings } from './stack-changes.js';

const CUSTOM_CONNECTION_COMMANDS = ['api', 'api-url', 'model', 'prompt-post-processing', 'additional-parameters', 'secret-id'];

const MODULE_NAME = 'connection-manager';
const NONE = '<None>';
const EMPTY = '<Empty>';

const DEFAULT_SETTINGS = {
    profiles: [],
    selectedProfile: null,
};

// Commands that can record an empty value into the profile
const ALLOW_EMPTY = [
    'stop-strings',
    'start-reply-with',
    // A profile without additional parameters has to remove the ones of the previous connection
    'additional-parameters',
    'prompt-post-processing',
];

const CC_COMMANDS = [
    'api',
    'preset',
    // Do not fix; CC needs to set the API twice because it could be overridden by the preset
    'api',
    'api-url',
    'model',
    'openrouter-providers',
    'proxy',
    'stop-strings',
    'start-reply-with',
    'reasoning-template',
    'prompt-post-processing',
    'additional-parameters',
    'secret-id',
    'regex-preset',
    'tools-profile',
    'decision-profile',
];

const TC_COMMANDS = [
    'api',
    'preset',
    'api-url',
    'model',
    'sysprompt',
    'sysprompt-state',
    'instruct',
    'context',
    'instruct-state',
    'tokenizer',
    'stop-strings',
    'start-reply-with',
    'reasoning-template',
    'secret-id',
    'regex-preset',
    'decision-profile',
];

const FANCY_NAMES = {
    'custom-connection': 'Custom connection',
    'api': 'API',
    'api-url': 'Server URL',
    'preset': 'Settings Preset',
    'model': 'Model',
    'openrouter-providers': 'OpenRouter Providers',
    'proxy': 'Proxy Preset',
    'sysprompt-state': 'Use System Prompt',
    'sysprompt': 'System Prompt Name',
    'instruct-state': 'Instruct Mode',
    'instruct': 'Instruct Template',
    'context': 'Context Template',
    'tokenizer': 'Tokenizer',
    'stop-strings': 'Custom Stopping Strings',
    'start-reply-with': 'Start Reply With',
    'reasoning-template': 'Reasoning Template',
    'prompt-post-processing': 'Prompt Post-Processing',
    'additional-parameters': 'Additional Parameters',
    'secret-id': 'Secret',
    'regex-preset': 'Regex Preset',
    'tools-profile': 'Tools Profile',
    'decision-profile': 'Decision Model',
};

/**
 * A wrapper for the connection manager spinner.
 */
class ConnectionManagerSpinner {
    /** @type {HTMLElement} */
    spinnerElement;

    constructor() {
        // @ts-ignore
        this.spinnerElement = document.getElementById('connection_profile_spinner');
    }

    start() {
        this.spinnerElement.classList.remove('hidden');
    }

    stop() {
        this.spinnerElement.classList.add('hidden');
    }
}

/**
 * Get named arguments for the command callback.
 * @param {object} [args] Additional named arguments
 * @param {string} [args.force] Whether to force setting the value
 * @returns {object} Named arguments
 */
function getNamedArguments(args = {}) {
    // None of the commands here use underscored args, but better safe than sorry
    return {
        _scope: new SlashCommandScope(),
        _abortController: new SlashCommandAbortController(),
        _debugController: new SlashCommandDebugController(),
        _parserFlags: {},
        _hasUnnamedArgument: false,
        quiet: 'true',
        ...args,
    };
}

/**
 * Gets the profiles that can be the active connection. The saved list also has profiles that only decide or route.
 * @returns {ConnectionProfile[]} Completion profiles
 */
const getWriterProfiles = () => extension_settings.connectionManager.profiles.filter(isCompletionProfile);

/** @type {() => SlashCommandEnumValue[]} */
const profilesProvider = () => [
    new SlashCommandEnumValue(NONE),
    ...getWriterProfiles().map(p => new SlashCommandEnumValue(p.name, null, enumTypes.name, enumIcons.server)),
];

/**
 * @typedef {Object} ConnectionProfile
 * @property {string} id Unique identifier
 * @property {string} mode Mode of the connection profile
 * @property {string} [name] Name of the connection profile
 * @property {string} [api] API
 * @property {string} [preset] Settings Preset
 * @property {string} [model] Model
 * @property {string} [openrouter-providers] JSON array of OpenRouter providers
 * @property {string} [proxy] Proxy Preset
 * @property {string} [instruct] Instruct Template
 * @property {string} [context] Context Template
 * @property {string} [instruct-state] Instruct Mode
 * @property {string} [tokenizer] Tokenizer
 * @property {string} [stop-strings] Custom Stopping Strings
 * @property {string} [start-reply-with] Start Reply With
 * @property {string} [reasoning-template] Reasoning Template
 * @property {string} [prompt-post-processing] Prompt Post-Processing
 * @property {string} [sysprompt] System Prompt Name
 * @property {string} [sysprompt-state] Use System Prompt
 * @property {string} [api-url] Server URL
 * @property {string} [secret-id] Secret ID
 * @property {string} [regex-preset] Regex Preset ID
 * @property {string} [tools-profile] Tools profile ID
 * @property {string[]} [exclude] Commands to exclude
 * @property {import('../../custom-providers.js').CustomConnectionSnapshot | {version: 1, excluded: true}} [custom-connection] Atomic resolved Custom connection
 */

/**
 * Finds the best match for the search value.
 * @param {string} value Search value
 * @returns {ConnectionProfile|null} Best match or null
 */
function findProfileByName(value) {
    // Try to find exact match
    const profile = getWriterProfiles().find(p => p.name === value);

    if (profile) {
        return profile;
    }

    // Try to find fuzzy match
    const fuse = new Fuse(getWriterProfiles(), { keys: ['name'] });
    const results = fuse.search(value);

    if (results.length === 0) {
        return null;
    }

    const bestMatch = results[0];
    return bestMatch.item;
}

/**
 * Decision Models can be switched off, and then its command does not exist. What a profile has saved for it stays, for when it is on again.
 * @param {string} command Name of a profile setting
 * @returns {boolean} Whether the setting can be read and applied now
 */
function isCommandAvailable(command) {
    return command !== 'decision-profile' || !!SlashCommandParser.commands[command];
}

/**
 * Reads the connection profile from the commands.
 * @param {string} mode Mode of the connection profile
 * @param {ConnectionProfile} profile Connection profile
 * @param {boolean} [cleanUp] Whether to clean up the profile
 */
async function readProfileFromCommands(mode, profile, cleanUp = false) {
    const commands = mode === 'cc' ? CC_COMMANDS : TC_COMMANDS;
    const opposingCommands = mode === 'cc' ? TC_COMMANDS : CC_COMMANDS;
    const excludeList = Array.isArray(profile.exclude) ? profile.exclude : [];
    const custom = mode === 'cc' && oai_settings.chat_completion_source === 'custom';
    const atomic = Object.hasOwn(profile, 'custom-connection') || custom && !CUSTOM_CONNECTION_COMMANDS.some(command => excludeList.includes(command));
    for (const command of commands) {
        try {
            if (excludeList.includes(command)) {
                continue;
            }

            // The provider selection only belongs to OpenRouter. Other profiles must not show or overwrite it.
            if (command === 'openrouter-providers' && oai_settings.chat_completion_source !== 'openrouter') {
                delete profile[command];
                continue;
            }

            if (!isCommandAvailable(command)) {
                continue;
            }

            const allowEmpty = ALLOW_EMPTY.includes(command);
            const args = getNamedArguments();
            // The id stays the same when the decision profile is renamed.
            if (command === 'decision-profile') args.return = 'id';
            const result = await SlashCommandParser.commands[command].callback(args, '');
            if (result || (allowEmpty && result === '')) {
                // The /prompt-post-processing getter reports "none" for an empty setting; store the real value.
                profile[command] = command === 'prompt-post-processing' && result === 'none' ? '' : result;
                continue;
            }
            // Without this, an update would keep a decision model that is not selected anymore.
            if (command === 'decision-profile') delete profile[command];
        } catch (error) {
            console.error(`Failed to execute command: ${command}`, error);
        }
    }

    if (cleanUp) {
        for (const command of commands) {
            if (command.endsWith('-state') && profile[command] === 'false') {
                delete profile[command.replace('-state', '')];
            }
        }
        for (const command of opposingCommands) {
            if (commands.includes(command)) {
                continue;
            }

            delete profile[command];
        }
    }
    if (custom && atomic) {
        profile.api = 'custom';
        if (excludeList.includes('custom-connection')) profile['custom-connection'] = { version: 1, excluded: true };
        else {
            const snapshot = captureCurrentCustomConnection();
            profile['custom-connection'] = snapshot;
            profile['api-url'] = snapshot.settings.custom_url;
            profile.model = snapshot.settings.custom_model;
            profile['prompt-post-processing'] = snapshot.settings.custom_prompt_post_processing;
            if (snapshot.credential.mode === 'legacy-custom' || snapshot.credential.mode === 'reference' && snapshot.credential.key === 'api_key_custom') profile['secret-id'] = snapshot.credential.id;
            else delete profile['secret-id'];
        }
    } else if (!custom) delete profile['custom-connection'];
}

/**
 * Creates a new connection profile.
 * @param {string} [forceName] Name of the connection profile
 * @returns {Promise<ConnectionProfile>} Created connection profile
 */
async function createConnectionProfile(forceName = null) {
    const mode = main_api === 'openai' ? 'cc' : 'tc';
    const id = uuidv4();
    /** @type {ConnectionProfile} */
    const profile = {
        id,
        mode,
        exclude: [],
    };

    await readProfileFromCommands(mode, profile);

    const profileForDisplay = makeFancyProfile(profile);
    const template = $(await renderExtensionTemplateAsync(MODULE_NAME, 'profile', { profile: profileForDisplay }));
    template.find('input[name="exclude"]').on('input', function () {
        const fancyName = String($(this).val());
        const keyName = Object.entries(FANCY_NAMES).find(x => x[1] === fancyName)?.[0];
        if (!keyName) {
            console.warn('Key not found for fancy name:', fancyName);
            return;
        }

        if (!Array.isArray(profile.exclude)) {
            profile.exclude = [];
        }

        const excludeState = !$(this).prop('checked');
        if (excludeState) {
            profile.exclude.push(keyName);
        } else {
            const index = profile.exclude.indexOf(keyName);
            index !== -1 && profile.exclude.splice(index, 1);
        }
    });
    const isNameTaken = (n) => extension_settings.connectionManager.profiles.some(p => p.name === n);
    const suggestedName = getUniqueName(collapseSpaces(`${profile.api ?? ''} ${profile.model ?? ''} - ${profile.preset ?? ''}`), isNameTaken);
    let name = forceName ?? await callGenericPopup(template, POPUP_TYPE.INPUT, suggestedName);
    // If it's cancelled, it will be false
    if (!name) {
        return null;
    }
    name = DOMPurify.sanitize(String(name));
    if (!name) {
        toastr.error(t`Name cannot be empty.`);
        return null;
    }

    if (isNameTaken(name) || name === NONE) {
        toastr.error(t`A profile with the same name already exists.`);
        return null;
    }

    if (Array.isArray(profile.exclude)) {
        for (const command of profile.exclude) {
            if (command === 'custom-connection') profile[command] = { version: 1, excluded: true };
            else delete profile[command];
        }
    }

    profile.name = String(name);
    return profile;
}

/**
 * Deletes the selected connection profile.
 * @returns {Promise<void>}
 */
async function deleteConnectionProfile() {
    const selectedProfile = extension_settings.connectionManager.selectedProfile;
    if (!selectedProfile) {
        return;
    }

    const index = extension_settings.connectionManager.profiles.findIndex(p => p.id === selectedProfile);
    if (index === -1) {
        return;
    }

    const profile = extension_settings.connectionManager.profiles[index];
    const name = profile.name;
    const confirm = await Popup.show.confirm(t`Are you sure you want to delete the selected profile?`, escapeHtml(name));

    if (!confirm) {
        return;
    }

    extension_settings.connectionManager.profiles.splice(index, 1);
    extension_settings.connectionManager.selectedProfile = null;
    markAsLoaded();
    saveSettingsDebounced();

    await eventSource.emit(event_types.CONNECTION_PROFILE_DELETED, profile);
}

/**
 * Formats the connection profile for display.
 * @param {ConnectionProfile} profile Connection profile
 * @returns {Object} Fancy profile
 */
function makeFancyProfile(profile) {
    return Object.entries(FANCY_NAMES).reduce((acc, [key, value]) => {
        if (Object.hasOwn(profile, 'custom-connection') && CUSTOM_CONNECTION_COMMANDS.includes(key)) return acc;
        if (key === 'custom-connection' && profile[key]) {
            let snapshot;
            try { snapshot = getProfileCustomConnection(profile); } catch (error) { acc[value] = error.message; return acc; }
            acc[value] = snapshot ? `${snapshot.provider?.label ?? t`Manual`} · ${snapshot.settings.custom_url} · ${snapshot.settings.custom_model}${snapshot.provider && !getCustomProvider(snapshot.provider.id) ? ` (${t`extension unavailable`})` : ''}` : t`Not included: uses the current connection. Required for background requests.`;
            return acc;
        }
        const allowEmpty = ALLOW_EMPTY.includes(key);
        if (!profile[key]) {
            if (profile[key] === '' && allowEmpty) {
                acc[value] = EMPTY;
            }
            return acc;
        }

        // UUID is not very useful in the UI, so we replace it with a label (if available)
        if (key === 'secret-id') {
            const label = getSecretLabelById(profile[key]);
            if (label) {
                acc[value] = label;
                return acc;
            }
        }

        if (key === 'decision-profile') {
            acc[value] = getProfileById(profile[key])?.name ?? t`Missing profile`;
            return acc;
        }

        if (key === 'regex-preset') {
            const label = extension_settings.regex_presets?.find(p => p.id === profile[key])?.name;
            if (label) {
                acc[value] = label;
                return acc;
            }
        }

        if (key === 'tools-profile') {
            acc[value] = findToolsProfile(profile[key])?.name ?? t`Deleted`;
            return acc;
        }

        acc[value] = profile[key];
        return acc;
    }, {});
}

/**
 * Applies the connection profile.
 * @param {ConnectionProfile} profile Connection profile
 * @param {function(): boolean} isCurrent Whether this selection still owns connection qualification
 * @param {function(): Promise<void>} qualifyConnection Qualify the committed connection within the selection queue
 * @returns {Promise<void>}
 */
async function applyConnectionProfile(profile, isCurrent, qualifyConnection) {
    if (!profile) {
        return;
    }

    const snapshot = getProfileCustomConnection(profile);
    if (profile.api && !getContext().CONNECT_API_MAP[profile.api]) throw new Error(`Unknown API: ${profile.api}`);
    const connectionFields = Object.values(settingsToUpdate).filter(([, , , connection]) => connection).map(([, field]) => field);
    const previous = { ...Object.fromEntries(connectionFields.map(field => [field, structuredClone(oai_settings[field])])), custom_provider_state: structuredClone(oai_settings.custom_provider_state) };
    const previousMainApi = main_api;
    const previousProviderId = previous.custom_provider_state?.active?.provider?.id ?? null;
    const previousApi = await SlashCommandParser.commands.api.callback(getNamedArguments(), '');
    const preset = (profile.preset && getPresetManager('openai')?.getCompletionPresetByName(profile.preset)) || {};
    const changesLegacyRoot = profile['api-url'] !== undefined && profile['api-url'] !== oai_settings.custom_url || oai_settings.bind_preset_to_connection && CUSTOM_CONNECTION_FIELDS.some(field => field !== 'custom_model' && preset[field] !== undefined && preset[field] !== oai_settings[field]);
    const legacy = snapshot === undefined && (profile.api === 'custom' || !profile.api && oai_settings.chat_completion_source === 'custom' && changesLegacyRoot) ? resolveLegacyCustomConnection(oai_settings, profile, preset) : undefined;
    const resolvedCustomConnection = snapshot ?? legacy;
    const compositional = snapshot === null;
    const transactional = snapshot !== undefined || legacy !== undefined;
    // Ordinary commands own their reconnects; cancel only a confirmed atomic replacement here.
    if (transactional && !compositional && $('.api_button.disabled').length) {
        cancelStatusCheck('Canceled because a Custom connection Profile is being applied');
        resultCheckStatus();
    }
    const release = transactional ? beginCustomConnectionTransition() : () => {};

    const mode = profile.mode;
    const commands = mode === 'cc' ? CC_COMMANDS : TC_COMMANDS;
    const spinner = new ConnectionManagerSpinner();
    spinner.start();

    const restorePrevious = async () => {
        await SlashCommandParser.commands.api.callback(getNamedArguments(), previousApi);
        Object.assign(oai_settings, previous);
        if (previous.custom_provider_state === undefined) delete oai_settings.custom_provider_state;
        for (const [selector, field, checkbox, connection] of Object.values(settingsToUpdate)) {
            if (!connection) continue;
            if (checkbox) $(selector).prop('checked', oai_settings[field]);
            else $(selector).val(oai_settings[field]);
        }
        refreshCustomConnection();
    };

    let failed = false;
    try {
        if (resolvedCustomConnection) await SlashCommandParser.commands.api.callback(getNamedArguments(), 'custom');
        for (const command of commands) {
            if ((snapshot !== undefined || resolvedCustomConnection) && CUSTOM_CONNECTION_COMMANDS.includes(command)) continue;
            if (!isCommandAvailable(command)) continue;
            // Profiles saved before the fix may hold the getter's "none" instead of an empty value.
            const argument = command === 'prompt-post-processing' && profile[command] === 'none' ? '' : profile[command];
            const allowEmpty = ALLOW_EMPTY.includes(command);
            if (!argument && !(allowEmpty && argument === '')) {
                continue;
            }
            try {
                const args = getNamedArguments({ ...(allowEmpty ? { force: 'true' } : {}), ...(transactional ? { connect: 'false', quiet: 'true' } : {}) });
                // Applying a regex preset reloads the chat. A chat change handler that selects a profile would wait for this one forever.
                if (command === 'regex-preset') args.await = 'false';
                // An MCP server that does not answer must not hold up the profile.
                if (command === 'tools-profile') args.await = 'false';
                // A deleted decision profile does not stop the switch, but nothing else would tell about it.
                if (command === 'decision-profile') args.quiet = 'false';
                await SlashCommandParser.commands[command].callback(args, argument);
            } catch (error) { throw new Error(`Could not apply profile setting ${command}.`, { cause: error }); }
        }
        if (resolvedCustomConnection) {
            await SlashCommandParser.commands.api.callback(getNamedArguments(), 'custom');
            // Save the actual outgoing tuple, never a preset's temporary connection fields.
            Object.assign(oai_settings, Object.fromEntries(CUSTOM_CONNECTION_FIELDS.map(field => [field, previous[field]])));
            oai_settings.custom_provider_state = structuredClone(previous.custom_provider_state);
            restoreCustomConnection(resolvedCustomConnection);
        } else if (compositional) {
            await restorePrevious();
        }
    } catch (error) {
        failed = true;
        await restorePrevious();
        throw error;
    } finally {
        spinner.stop();
        release();
        if (failed && transactional) resultCheckStatus();
    }

    if (transactional && !compositional) {
        commitCustomConnection(previousProviderId);
        if (previousMainApi !== main_api) await eventSource.emit(event_types.MAIN_API_CHANGED, { apiId: main_api });
        if (previous.chat_completion_source !== oai_settings.chat_completion_source) await eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, oai_settings.chat_completion_source);
        // A newer selection may have arrived while commands or final events were awaited.
        if (isCurrent()) await qualifyConnection();
    }
}

/**
 * Updates the selected connection profile.
 * @param {ConnectionProfile} profile Connection profile
 * @returns {Promise<void>}
 */
async function updateConnectionProfile(profile) {
    const mode = main_api === 'openai' ? 'cc' : 'tc';
    const live = getLiveLayers();
    if (!isComposedProfile(profile) && !profile.values && !live.stack.length) {
        profile.mode = mode;
        await readProfileFromCommands(mode, profile, true);
        markAsLoaded();
        return;
    }

    const read = { ...structuredClone(profile), mode };
    await readProfileFromCommands(mode, read, true);
    const composition = resolveComposition({ profiles: extension_settings.connectionManager.profiles, profileId: profile.id, live });
    const { profile: updated, skipped } = separateOwnSettings({ saved: profile, read, setup: await readLiveSetup(), composition });
    for (const key of Object.keys(profile)) if (!Object.hasOwn(updated, key)) delete profile[key];
    Object.assign(profile, updated);
    markAsLoaded();
    if (skipped.length) {
        const names = [...new Set(skipped.map(x => findEntry(composition.entries, x.path)?.name))].filter(Boolean).join(', ');
        const settings = skipped.map(x => FANCY_NAMES[x.key] ?? getField(x.key).label).join(', ');
        toastr.warning(t`Settings from other profiles were not saved: ${settings}. Change them in: ${names}`, t`Some settings were not saved`);
    }
}

/**
 * @param {import('../../connection-profiles/composition.js').CompositionEntry[]} entries Entries of a resolved profile
 * @param {string} path Path to look for
 * @returns {import('../../connection-profiles/composition.js').CompositionEntry|undefined} Entry at this path
 */
function findEntry(entries, path) {
    for (const entry of entries) {
        const found = entry.path === path ? entry : findEntry(entry.children, path);
        if (found) return found;
    }
}

/**
 * Adds, renames or removes a profile in the dropdown.
 * @param {string} id Profile that was created, changed or deleted
 */
function updateDropdown(id) {
    const dropdown = /** @type {HTMLSelectElement} */ (document.getElementById('connection_profiles'));
    const { profiles, selectedProfile } = extension_settings.connectionManager;
    const profile = profiles.find(x => x.id === id && isCompletionProfile(x));
    [...dropdown.options].find(option => option.value === id)?.remove();
    if (!profile) return;
    const next = [...dropdown.options].slice(1).find(option => option.text.localeCompare(profile.name) > 0);
    dropdown.add(new Option(profile.name, id, false, id === selectedProfile), next ?? null);
}

/**
 * Renders the connection profile details.
 * @param {HTMLSelectElement} profiles Select element containing connection profiles
 */
function renderConnectionProfiles(profiles) {
    profiles.innerHTML = '';
    const noneOption = document.createElement('option');

    noneOption.value = '';
    noneOption.textContent = NONE;
    noneOption.selected = !extension_settings.connectionManager.selectedProfile;
    profiles.appendChild(noneOption);

    extension_settings.connectionManager.profiles.sort((a, b) => a.name.localeCompare(b.name));
    for (const profile of getWriterProfiles()) {
        const option = document.createElement('option');
        option.value = profile.id;
        option.textContent = profile.name;
        option.selected = profile.id === extension_settings.connectionManager.selectedProfile;
        profiles.appendChild(option);
    }
}

/**
 * Renders the content of the details element.
 * @param {HTMLElement} detailsContent Content element of the details
 */
async function renderDetailsContent(detailsContent) {
    detailsContent.innerHTML = '';
    if (detailsContent.classList.contains('hidden')) {
        return;
    }
    const selectedProfile = extension_settings.connectionManager.selectedProfile;
    const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
    if (profile) {
        const profileForDisplay = makeFancyProfile(profile);
        const templateParams = { profile: profileForDisplay };
        if (Array.isArray(profile.exclude) && profile.exclude.length > 0) {
            templateParams.omitted = profile.exclude.map(e => FANCY_NAMES[e]).join(', ');
        }
        const template = await renderExtensionTemplateAsync(MODULE_NAME, 'view', templateParams);
        detailsContent.innerHTML = template;
    } else {
        detailsContent.textContent = t`No profile selected`;
    }
}

/**
 * Callback for the /profile-genstream command
 * Generates text using Connection Manager with streaming display support.
 * @param {object} args Named arguments
 * @param {string} value Unnamed argument (the prompt)
 * @returns {Promise<string>} The generated text, optionally with formatted reasoning
 */
async function generateStreamCallback(args, value) {
    if (!value) {
        console.warn('WARN: No argument provided for /profile-genstream command');
        return '';
    }

    // Check if Connection Manager is available
    const context = getContext();
    if (context.extensionSettings.disabledExtensions.includes('connection-manager')) {
        toastr.error(t`Connection Manager is required for /profile-genstream. Use /gen or /genraw instead.`);
        return '';
    }

    const profileIdOrName = args?.profile;
    const includeReasoning = isTrueBoolean(args?.reasoning);
    const systemPrompt = typeof args?.system == 'string' ? args.system : '';
    const maxTokens = Number(args?.length ?? 2048) || 2048;
    const lock = isTrueBoolean(args?.lock);
    const generatingLabel = typeof args?.generating === 'string' ? args.generating : 'Generating...';
    const completedLabel = typeof args?.completed === 'string' ? args.completed : 'Generated';
    const enableStop = !isFalseBoolean(args?.stop);
    const onStopClosure = args?.onStop instanceof SlashCommandClosure ? args.onStop : null;
    const onCompleteClosure = args?.onComplete instanceof SlashCommandClosure ? args.onComplete : null;

    // Parse delay: 'infinite' or negative = null (stay open), number = delay in ms
    let completeDelay = 3000; // Default 3 seconds
    if (args?.delay !== undefined) {
        if (typeof args.delay === 'string' && args.delay.toLowerCase() === 'infinite') {
            completeDelay = null; // Stay until user closes
        } else {
            const parsed = Number(args.delay);
            if (!isNaN(parsed) && parsed >= 0) {
                completeDelay = parsed;
            } else if (!isNaN(parsed) && parsed < 0) {
                completeDelay = null; // Negative = infinite
            }
        }
    }

    // Create abort controller for stop functionality (when stop is enabled)
    const abortController = enableStop ? new AbortController() : null;

    // Compose the stop handler: abort the request + optionally invoke user closure
    const onStopHandler = enableStop ? async () => {
        abortController.abort();
        if (onStopClosure) {
            try {
                const localClosure = onStopClosure.getCopy();
                localClosure.onProgress = () => { };
                await localClosure.execute();
            } catch (e) {
                console.error('[GenStream] Error executing onStop closure', e);
            }
        }
    } : null;

    try {
        if (lock) {
            deactivateSendButtons();
        }

        // Determine which profile to use
        // Use the currently selected profile if no profile specified
        let effectiveProfileId = context.extensionSettings.connectionManager.selectedProfile;

        const profiles = getWriterProfiles();

        if (profileIdOrName) {
            // Use try to find profile by id first, then fuse search
            const profile = profiles.find(p => p.id === profileIdOrName);
            if (profile) {
                effectiveProfileId = profile.id;
            } else {
                const keys = [
                    { name: 'name', weight: 10 },
                ];
                const fuseResults = performFuzzySearch('profile', profiles, keys, profileIdOrName);
                if (fuseResults.length > 0) {
                    effectiveProfileId = fuseResults[0].item.id;
                } else {
                    toastr.warning(t`Connection profile not found: ${profileIdOrName}`);
                    return '';
                }
            }
        }

        if (!effectiveProfileId) {
            toastr.error(t`No connection profile specified or selected. Use profile= argument or select a profile in Connection Manager.`);
            return '';
        }

        // Create streaming display
        const display = new StreamingDisplay();
        display.show({
            label: generatingLabel,
            icon: ConnectionManagerRequestService.getProfileIcon(effectiveProfileId),
            onStop: onStopHandler,
        });

        const messages = [
            ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
            { role: 'user', content: value },
        ];

        let finalText = '';
        let finalReasoning = '';

        /** Gets the final (if requested, formatted) text to return for this command @returns {string} */
        function buildResultText() {
            // Format output with reasoning if requested
            if (includeReasoning && finalReasoning) {
                const { formatted } = formatReasoning(finalReasoning, finalText);
                return formatted;
            }

            return finalText;
        }

        try {
            // Attempt streaming first
            const streamResponse = await ConnectionManagerRequestService.sendRequest(
                effectiveProfileId,
                messages,
                maxTokens,
                { extractData: true, includePreset: true, stream: true, signal: abortController?.signal ?? undefined },
            );

            if (typeof streamResponse === 'function') {
                const generator = streamResponse();
                for await (const chunk of generator) {
                    finalText = chunk.text;
                    finalReasoning = chunk.state?.reasoning || '';
                    display.updateReasoning(finalReasoning);
                    display.updateContent(finalText);
                }
            } else {
                // Non-streaming fallback within the try block
                const extracted = streamResponse;
                finalText = extracted?.content || '';
                finalReasoning = extracted?.reasoning || '';
                if (finalReasoning) {
                    display.updateReasoning(finalReasoning);
                }
                display.updateContent(finalText);
            }
        } catch (error) {
            // If the user clicked stop, don't retry — show stopped state and return empty
            if (abortController?.signal?.aborted) {
                display.markStopped({ label: `${generatingLabel} [Stopped]` });
                return buildResultText();
            }

            console.warn('[Slash Commands] Streaming failed, falling back to non-streaming:', error);
            display.hide({ instant: true });

            // Retry with non-streaming
            const response = await ConnectionManagerRequestService.sendRequest(
                effectiveProfileId,
                messages,
                maxTokens,
                { extractData: true, includePreset: true, stream: false },
            );

            const extracted = /** @type {import('../../custom-request.js').ExtractedData} */ (response);
            finalText = extracted?.content || '';
            finalReasoning = extracted?.reasoning || '';

            // Show quick non-streaming display
            display.show({
                label: generatingLabel,
                icon: ConnectionManagerRequestService.getProfileIcon(effectiveProfileId),
            });
            if (finalReasoning) {
                display.updateReasoning(finalReasoning);
            }
            display.updateContent(finalText);
        }

        // Mark as complete with delay (null = stay open until user closes)
        display.complete({ label: completedLabel, delay: completeDelay });

        // Invoke onComplete closure if provided
        if (onCompleteClosure) {
            try {
                const localClosure = onCompleteClosure.getCopy();
                localClosure.onProgress = () => { };
                await localClosure.execute();
            } catch (e) {
                console.error('[GenStream] Error executing onComplete closure', e);
            }
        }

        if (!finalText) {
            toastr.warning(t`Generation returned empty result`);
            return '';
        }

        return buildResultText();
    } catch (err) {
        console.error('Error on /genstream generation', err);
        toastr.error(err.message, t`API Error`, { preventDuplicates: true });
        return '';
    } finally {
        if (lock) {
            activateSendButtons();
        }
    }
}

export async function init() {
    extension_settings.connectionManager = extension_settings.connectionManager || structuredClone(DEFAULT_SETTINGS);

    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (extension_settings.connectionManager[key] === undefined) {
            extension_settings.connectionManager[key] = DEFAULT_SETTINGS[key];
        }
    }

    const container = document.getElementById('rm_api_block');
    const settings = await renderExtensionTemplateAsync(MODULE_NAME, 'settings');
    container.insertAdjacentHTML('afterbegin', settings);

    /** @type {HTMLSelectElement} */
    // @ts-ignore
    const profiles = document.getElementById('connection_profiles');
    renderConnectionProfiles(profiles);

    function toggleProfileSpecificButtons() {
        const profileId = extension_settings.connectionManager.selectedProfile;
        const profileSpecificButtons = ['update_connection_profile', 'reload_connection_profile', 'delete_connection_profile'];
        profileSpecificButtons.forEach(id => document.getElementById(id).classList.toggle('disabled', !profileId));
    }
    toggleProfileSpecificButtons();

    // Serialize command side effects, while suppressing obsolete selection success.
    let selectionRevision = 0;
    let selectionQueue = Promise.resolve();
    let qualifyingProfile = false;
    async function qualifyConnection() {
        qualifyingProfile = true;
        try {
            await connectChatCompletion();
        } finally {
            qualifyingProfile = false;
        }
    }
    function selectProfile(profileId) {
        const revision = ++selectionRevision;
        // Unblock a superseded Profile operation already awaiting qualification in the queue.
        if (qualifyingProfile) {
            cancelStatusCheck('Canceled because another connection Profile was selected');
            resultCheckStatus();
        }
        const operation = selectionQueue.catch(() => {}).then(async () => {
            if (revision !== selectionRevision) return;
            const profile = profileId ? getWriterProfiles().find(p => p.id === profileId) : null;
            if (profileId && !profile) throw new Error('Connection profile no longer exists.');
            let replaced;
            if (profile) {
                const prepared = await prepareProfile(profile);
                replaced = prepared.replaced;
                await applyConnectionProfile(prepared.profile, () => revision === selectionRevision, qualifyConnection);
                applyGenerationValues(prepared.profile.values);
            }
            if (revision !== selectionRevision) return;
            extension_settings.connectionManager.selectedProfile = profileId || null;
            clearLiveLayers();
            markAsLoaded(replaced ?? { values: {} });
            profiles.value = profileId;
            saveSettingsDebounced();
            await renderDetailsContent(detailsContent);
            toggleProfileSpecificButtons();
            await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, profile?.name ?? NONE);
        });
        selectionQueue = operation;
        return operation;
    }
    connectLiveStack({
        run: (task) => {
            const operation = selectionQueue.catch(() => {}).then(task);
            selectionQueue = operation;
            return operation;
        },
        apply: (change) => {
            const revision = selectionRevision;
            return applyConnectionProfile(change, () => revision === selectionRevision, qualifyConnection);
        },
    });
    markAsLoaded();
    function selectionError(error) {
        profiles.value = extension_settings.connectionManager.selectedProfile ?? '';
        toastr.error(error.message, t`Could not load connection profile`);
    }
    profiles.addEventListener('change', () => { void selectProfile(profiles.value).catch(selectionError); });

    const reloadButton = document.getElementById('reload_connection_profile');
    reloadButton.addEventListener('click', async () => {
        const selectedProfile = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
        if (!profile) {
            console.log('No profile selected');
            return;
        }
        try { await selectProfile(profile.id); } catch (error) { selectionError(error); return; }
        toastr.success(t`Connection profile reloaded`, '', { timeOut: 1500 });
    });

    const createButton = document.getElementById('create_connection_profile');
    createButton.addEventListener('click', async () => {
        const profile = await createConnectionProfile();
        if (!profile) {
            return;
        }
        extension_settings.connectionManager.profiles.push(profile);
        extension_settings.connectionManager.selectedProfile = profile.id;
        markAsLoaded();
        saveSettingsDebounced();
        renderConnectionProfiles(profiles);
        await renderDetailsContent(detailsContent);
        await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, profile);
        await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, profile.name);
    });

    const updateButton = document.getElementById('update_connection_profile');
    updateButton.addEventListener('click', async () => {
        const selectedProfile = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
        if (!profile) {
            console.log('No profile selected');
            return;
        }
        const oldProfile = structuredClone(profile);
        await updateConnectionProfile(profile);
        await renderDetailsContent(detailsContent);
        saveSettingsDebounced();
        await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
        await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, profile.name);
        toastr.success(t`Connection profile updated`, '', { timeOut: 1500 });
    });

    const deleteButton = document.getElementById('delete_connection_profile');
    deleteButton.addEventListener('click', async () => {
        await deleteConnectionProfile();
        renderConnectionProfiles(profiles);
        await renderDetailsContent(detailsContent);
        await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, NONE);
    });

    const editButton = document.getElementById('edit_connection_profile');
    editButton.addEventListener('click', async () => {
        const selectedProfile = extension_settings.connectionManager.selectedProfile;
        const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
        if (!profile) {
            console.log('No profile selected');
            return;
        }
        if (!Array.isArray(profile.exclude)) {
            profile.exclude = [];
        }

        let saveChanges = false;
        const sortByViewOrder = (a, b) => Object.keys(FANCY_NAMES).indexOf(a) - Object.keys(FANCY_NAMES).indexOf(b);
        const commands = Object.hasOwn(profile, 'custom-connection') ? ['custom-connection', ...CC_COMMANDS.filter(command => !CUSTOM_CONNECTION_COMMANDS.includes(command))] : profile.mode === 'cc' ? CC_COMMANDS : TC_COMMANDS;
        const settings = commands.slice().sort(sortByViewOrder).reduce((acc, command) => {
            const fancyName = FANCY_NAMES[command];
            acc[fancyName] = !profile.exclude.includes(command);
            return acc;
        }, {});
        const template = $(await renderExtensionTemplateAsync(MODULE_NAME, 'edit', { name: profile.name, settings }));
        let newName = await callGenericPopup(template, POPUP_TYPE.INPUT, profile.name, {
            customButtons: [{
                text: t`Save and Update`,
                classes: ['popup-button-ok'],
                result: POPUP_RESULT.AFFIRMATIVE,
                action: () => {
                    saveChanges = true;
                },
            }],
        });

        // If it's cancelled, it will be false
        if (!newName) {
            return;
        }
        newName = DOMPurify.sanitize(String(newName));
        if (!newName) {
            toastr.error(t`Name cannot be empty.`);
            return;
        }

        if (profile.name !== newName && extension_settings.connectionManager.profiles.some(p => p.name === newName)) {
            toastr.error(t`A profile with the same name already exists.`);
            return;
        }

        const newExcludeList = template.find('input[name="exclude"]:not(:checked)').map(function () {
            return Object.entries(FANCY_NAMES).find(x => x[1] === String($(this).val()))?.[0];
        }).get();

        const oldProfile = structuredClone(profile);
        if (newExcludeList.length !== profile.exclude.length || !newExcludeList.every(e => profile.exclude.includes(e))) {
            profile.exclude = newExcludeList;
            for (const command of newExcludeList) {
                if (command === 'custom-connection') profile[command] = { version: 1, excluded: true };
                else delete profile[command];
            }
            if (saveChanges) {
                await updateConnectionProfile(profile);
            } else {
                toastr.info(t`Press "Update" to record them into the profile.`, 'Included settings list updated');
            }
        }

        markAsLoaded();
        if (profile.name !== newName) {
            toastr.success(t`Connection profile renamed.`);
            profile.name = newName;
        }

        saveSettingsDebounced();
        await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
        renderConnectionProfiles(profiles);
        await renderDetailsContent(detailsContent);
    });

    /** @type {HTMLElement} */
    const viewDetails = document.getElementById('view_connection_profile');
    const detailsContent = document.getElementById('connection_profile_details_content');
    viewDetails.addEventListener('click', async () => {
        viewDetails.classList.toggle('active');
        detailsContent.classList.toggle('hidden');
        await renderDetailsContent(detailsContent);
    });

    initProfileCommands();
    // The profile manager, commands and other extensions change the list too
    for (const event of [event_types.CONNECTION_PROFILE_CREATED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED]) {
        eventSource.on(event, (...args) => updateDropdown(args.at(-1).id));
    }
    initStackCommands();
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile',
        helpString: 'Switch to a connection profile or return the name of the current profile in no argument is provided. Use <code>&lt;None&gt;</code> to switch to no profile.',
        returns: 'name of the profile',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Name of the connection profile',
                enumProvider: profilesProvider,
                isRequired: false,
            }),
        ],
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'await',
                description: 'Wait for the connection profile to be applied before returning.',
                isRequired: false,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'true',
                enumList: commonEnumProviders.boolean('trueFalse')(),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'timeout',
                description: 'Maximum time to wait for the API connection to be established, in milliseconds. Set to 0 to disable. Only applies when await=true.',
                isRequired: false,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '2000',
            }),
        ],
        callback: async (args, value) => {
            if (!value || typeof value !== 'string') {
                const selectedProfile = extension_settings.connectionManager.selectedProfile;
                const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
                if (!profile) {
                    return NONE;
                }
                return profile.name;
            }

            if (value === NONE) {
                await selectProfile('');
                return NONE;
            }

            const profile = findProfileByName(value);

            if (!profile) {
                return '';
            }

            const shouldAwait = !isFalseBoolean(String(args?.await));
            const selection = selectProfile(profile.id);

            if (shouldAwait) {
                await selection;

                // We should also await the connection to be established
                const parsedTimeout = parseInt(args?.timeout?.toString());
                const timeout = !isNaN(parsedTimeout) ? Math.max(0, parsedTimeout) : 2000;
                if (timeout > 0) {
                    await waitUntilCondition(() => online_status !== 'no_connection', timeout, 100, { rejectOnTimeout: false });
                }
            } else void selection.catch(selectionError);

            return profile.name;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-list',
        helpString: 'List all connection profile names. Profiles that cannot be the active connection are only listed if their kind is given.',
        returns: 'list of profile names',
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'kind',
                description: 'Kind of profile to list.',
                isRequired: false,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: PROFILE_KINDS.COMPLETION,
                enumList: Object.values(PROFILE_KINDS),
            }),
        ],
        callback: (args) => {
            const kind = String(args?.kind ?? '') || PROFILE_KINDS.COMPLETION;
            return JSON.stringify(extension_settings.connectionManager.profiles.filter(p => getProfileKind(p) === kind).map(p => p.name));
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-create',
        returns: 'name of the new profile',
        helpString: 'Create a new connection profile using the current settings.',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'name of the new connection profile',
                isRequired: true,
                typeList: [ARGUMENT_TYPE.STRING],
            }),
        ],
        callback: async (_args, name) => {
            if (!name || typeof name !== 'string') {
                toastr.warning(t`Please provide a name for the new connection profile.`);
                return '';
            }
            const profile = await createConnectionProfile(name);
            if (!profile) {
                return '';
            }
            extension_settings.connectionManager.profiles.push(profile);
            extension_settings.connectionManager.selectedProfile = profile.id;
            markAsLoaded();
            saveSettingsDebounced();
            renderConnectionProfiles(profiles);
            await renderDetailsContent(detailsContent);
            await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, profile);
            return profile.name;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-update',
        helpString: 'Update the selected connection profile.',
        callback: async () => {
            const selectedProfile = extension_settings.connectionManager.selectedProfile;
            const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
            if (!profile) {
                toastr.warning(t`No profile selected.`);
                return '';
            }
            const oldProfile = structuredClone(profile);
            await updateConnectionProfile(profile);
            await renderDetailsContent(detailsContent);
            saveSettingsDebounced();
            await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, oldProfile, profile);
            return profile.name;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-get',
        helpString: 'Get the details of the connection profile. Returns the selected profile if no argument is provided.',
        returns: 'object of the selected profile',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Name of the connection profile',
                enumProvider: profilesProvider,
                isRequired: false,
            }),
        ],
        callback: async (_args, value) => {
            if (!value || typeof value !== 'string') {
                const selectedProfile = extension_settings.connectionManager.selectedProfile;
                const profile = extension_settings.connectionManager.profiles.find(p => p.id === selectedProfile);
                if (!profile) {
                    return '';
                }
                return JSON.stringify(profile);
            }

            const profile = findProfileByName(value);
            if (!profile) {
                return '';
            }
            return JSON.stringify(profile);
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-genstream',
        callback: generateStreamCallback,
        returns: t`generated text`,
        namedArgumentList: [
            new SlashCommandNamedArgument(
                'lock', t`lock user input during generation`, [ARGUMENT_TYPE.BOOLEAN], false, false, 'off', commonEnumProviders.boolean('onOff')(),
            ),
            SlashCommandNamedArgument.fromProps({
                name: 'profile',
                description: t`connection profile ID to use for generation`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: commonEnumProviders.connectionProfiles(),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'reasoning',
                description: t`include formatted reasoning in the output`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
                enumProvider: commonEnumProviders.boolean('trueFalse'),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'system',
                description: t`system prompt at the start`,
                typeList: [ARGUMENT_TYPE.STRING],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'length',
                description: t`API response length in tokens`,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '2048',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'generating',
                description: t`label/title for the generation display`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'Generating...',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'completed',
                description: t`updated label/title for when generation completes`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'Generated',
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'delay',
                description: t`auto-hide delay in ms after generation completes. Use "infinite" or negative to keep until manually closed`,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '3000',
                enumList: [
                    new SlashCommandEnumValue('infinite', 'Keep the streaming display open until manually closed', 'command', '♾️'),
                    new SlashCommandEnumValue('any delay in seconds', null, 'number', '⌚', () => true, input => input),
                ],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'stop',
                description: t`show a stop button on the streaming display that aborts generation when clicked`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'true',
                enumProvider: commonEnumProviders.boolean('trueFalse'),
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'onStop',
                description: t`closure to execute when the stop button is clicked (in addition to aborting the request)`,
                typeList: [ARGUMENT_TYPE.CLOSURE],
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'onComplete',
                description: t`closure to execute after generation completes successfully`,
                typeList: [ARGUMENT_TYPE.CLOSURE],
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'prompt',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
            }),
        ],
        helpString: `
            <div>
                ${t`Generates text using Connection Manager with streaming display. Shows live generation progress including reasoning (thinking) and content.`}
            </div>
            <div>
                ${t`Requires Connection Manager extension. Uses the currently selected profile or the specified profile= argument.`}
            </div>
            <div>
                ${t`Use reasoning=true to include formatted reasoning in the output (using the defined reasoning template). This can be parsed later with /reasoning-parse.`}
            </div>
            <div>
                ${t`Use delay to control auto-hide behavior: number (ms), "infinite", or negative to keep the display open until manually closed. The display shows a green LED when complete.`}
            </div>
            <div>
                ${t`A stop button is shown by default (stop=true). Click it to abort generation and return whatever was streamed so far. Use stop=false to hide the stop button.`}
            </div>
            <div>
                ${t`Use onStop and onComplete closures for custom behavior when generation is stopped or completes.`}
            </div>
            <div>
                ${t`Example: <pre><code>/profile-genstream profile=my-profile-id reasoning=true Summarize the following text</code></pre>`}
            </div>
            <div>
                ${t`Example with infinite display: <pre><code>/profile-genstream delay=infinite Tell me a story</code></pre>`}
            </div>
            <div>
                ${t`Example with custom stop handler: <pre><code>/profile-genstream onStop={: /echo "Generation stopped!" :} Tell me a story</code></pre>`}
            </div>
        `,
    }));

    mountProfileManager();
}
