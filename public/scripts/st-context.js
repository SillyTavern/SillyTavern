import {
    activateSendButtons,
    addOneMessage,
    appendMediaToMessage,
    callPopup,
    characters,
    chat,
    chat_metadata,
    CONNECT_API_MAP,
    create_save,
    deactivateSendButtons,
    event_types,
    eventSource,
    extension_prompts,
    extractMessageFromData,
    Generate,
    generateQuietPrompt,
    getCharacters,
    getCurrentChatId,
    getRequestHeaders,
    getThumbnailUrl,
    main_api,
    max_context,
    menu_type,
    messageFormatting,
    name1,
    name2,
    online_status,
    openCharacterChat,
    processDroppedFiles,
    reloadCurrentChat,
    renameChat,
    saveChatConditional,
    saveMetadata,
    saveReply,
    saveSettingsDebounced,
    selectCharacterById,
    sendGenerationRequest,
    sendStreamingRequest,
    sendSystemMessage,
    setExtensionPrompt,
    stopGeneration,
    streamingProcessor,
    substituteParams,
    substituteParamsExtended,
    this_chid,
    updateChatMetadata,
    updateMessageBlock,
    printMessages,
    clearChat,
    unshallowCharacter,
    deleteLastMessage,
    getCharacterCardFields,
    swipe_right,
    swipe_left,
    generateRaw,
    generateRawData,
    showSwipeButtons,
    hideSwipeButtons,
    deleteMessage,
    refreshSwipeButtons,
    swipe,
    isSwipingAllowed,
    swipeState,
    ensureMessageMediaIsArray,
    getMediaDisplay,
    getMediaIndex,
    scrollChatToBottom,
    scrollOnMediaLoad,
    getOneCharacter,
    getCharacterSource,
    sendChatInput,
    isGenerating,
    attachFiles,
    clearPendingFileAttachments,
    getPendingFileAttachments,
} from '../script.js';
import {
    extension_settings,
    getExtensionManifest,
    ModuleWorkerWrapper,
    openThirdPartyExtensionMenu,
    renderExtensionTemplate,
    renderExtensionTemplateAsync,
    saveMetadataDebounced,
    UNSET_VALUE,
    writeExtensionField,
    writeExtensionFieldBulk,
} from './extensions.js';
import { groups, openGroupChat, selected_group, unshallowGroupMembers } from './group-chats.js';
import { addLocaleData, getCurrentLocale, t, translate } from './i18n.js';
import { hideLoader, showLoader } from './loader.js';
import { loader } from './action-loader.js';
import { MacrosParser } from './macros.js';
import { getActiveCustomProviderId, getChatCompletionModel, oai_settings, selectCustomProvider } from './openai.js';
import { PROVIDER_REQUEST_API_VERSION, createProviderKeyButton, getProviderKeyName, hasProviderKey, sendProviderRequest } from './provider-requests.js';
import { CUSTOM_PROVIDER_API_VERSION, CUSTOM_PROVIDER_CONTROLS, registerCustomProvider, getCustomProvider, listCustomProviders } from './custom-providers.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { power_user, registerDebugFunction } from './power-user.js';
import { getPresetManager } from './preset-manager.js';
import { humanizedDateTime, isMobile, shouldSendOnEnter } from './RossAscends-mods.js';
import { ScraperManager } from './scrapers.js';
import { executeSlashCommands, executeSlashCommandsWithOptions, registerSlashCommand } from './slash-commands.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { SlashCommandEnumValue } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { tag_map, tags, importTags } from './tags.js';
import { getTextGenServer, textgenerationwebui_settings } from './textgen-settings.js';
import { tokenizers, getTextTokens, getTokenCount, getTokenCountAsync, getTokenizerModel } from './tokenizers.js';
import { ToolManager, ToolResult } from './tool-calling.js';
import { accountStorage } from './util/AccountStorage.js';
import { timestampToMoment, uuidv4, importFromExternalUrl, getCallingExtensionId } from './utils.js';
import { addGlobalVariable, addLocalVariable, decrementGlobalVariable, decrementLocalVariable, deleteGlobalVariable, deleteLocalVariable, existsGlobalVariable, existsLocalVariable, getGlobalVariable, getLocalVariable, incrementGlobalVariable, incrementLocalVariable, setGlobalVariable, setLocalVariable } from './variables.js';
import { convertCharacterBook, getWorldInfoPrompt, loadWorldInfo, reloadEditor, saveWorldInfo, updateWorldInfoList, world_names } from './world-info.js';
import { ChatCompletionService, TextCompletionService } from './custom-request.js';
import { ConnectionManagerRequestService } from './extensions/shared.js';
import { updateReasoningUI, parseReasoningFromString, getReasoningTemplateByName } from './reasoning.js';
import { IGNORE_SYMBOL } from './constants.js';
import { macros } from './macros/macro-system.js';
import { MessageFormatter } from './message-formatter.js';
import { listActions, registerAction } from './actions.js';
import { memory } from './memory.js';
import { DECISION_API_VERSION } from './extensions/decision-models/contract.js';
import { getActiveRoute, getPinnedProfileId, pinNextReply, setRoute, testRoute } from './extensions/decision-models/routing.js';
import { selectConnectionProfile } from './extensions/decision-models/selection.js';
import { isDecisionModelsEnabled } from './extensions/decision-models/settings.js';
import { listModelsOfProfile } from './extensions/decision-models/models.js';
import { evaluateDecisions, getDecisionCapabilities, getDecisionDiagnostics, listDecisionProfiles } from './extensions/decision-models/service.js';
import { getWorldInfoDecisionReport } from './extensions/decision-models/world-info.js';
import { deleteProfile, duplicateProfile, exportProfilesById, getProfileMetadataById, importProfilesFromData, isConnectionManagerEnabled, listProfileMetadata, saveProfile, setProfileDescription } from './connection-profiles/store.js';
import { addToProfileStack, chooseInProfileStack, getSharedConnection, getStack, getStackChoice, moveInProfileStack, removeFromProfileStack, savePartialProfile, setSharedConnection, setStackedEnabled } from './extensions/connection-manager/stacks.js';

/**
 * Registers a Custom provider for the extension the call comes from.
 * The owner is always read from the call stack and cannot be supplied: it is what the interface shows as the
 * provider's origin, and what removes the provider when the extension is disabled.
 * @param {string} providerId Short stable slug of the provider
 * @param {import('./custom-providers.js').CustomProviderDefinition} definition Provider definition
 * @returns {import('./custom-providers.js').Registration} Registration handle
 */
function registerCustomProviderFromContext(providerId, definition, ...rest) {
    if (rest.length) {
        throw new Error('register() takes a provider ID and a definition. The owning extension is detected, not passed.');
    }
    const owner = getCallingExtensionId();
    if (!owner) {
        throw new Error('A Custom provider can only be registered from an extension.');
    }
    return registerCustomProvider(owner, providerId, definition);
}

export function getContext() {
    return {
        /**
         * Custom providers: lets an extension add a named provider on top of the Custom (OpenAI-compatible) connection.
         * @type {import('./custom-providers.js').CustomProvidersApi}
         */
        customProviders: { apiVersion: CUSTOM_PROVIDER_API_VERSION, register: registerCustomProviderFromContext, get: getCustomProvider, list: listCustomProviders, select: selectCustomProvider, active: getActiveCustomProviderId, controls: CUSTOM_PROVIDER_CONTROLS },
        /**
         * Keyed provider requests: lets an extension call the API of a provider with a key the user saved for its host.
         * The key stays on the server.
         */
        providerRequests: { apiVersion: PROVIDER_REQUEST_API_VERSION, send: sendProviderRequest, hasKey: hasProviderKey, getKeyName: getProviderKeyName, createKeyButton: createProviderKeyButton },
        /**
         * Decisions: ask a saved connection structured questions about any text or data, apart from the chat.
         * The result is data. It is never run as a command.
         * Users can switch the extension "Decision Models" off. Then `isEnabled()` is false, and every answer has the error `disabled`.
         */
        decisions: { apiVersion: DECISION_API_VERSION, isEnabled: isDecisionModelsEnabled, evaluate: evaluateDecisions, selectConnectionProfile, getCapabilities: getDecisionCapabilities, listProfiles: listDecisionProfiles, listModels: listModelsOfProfile, getDiagnostics: getDecisionDiagnostics, getWorldInfoReport: getWorldInfoDecisionReport, routing: { getActive: getActiveRoute, set: setRoute, pinNextReply, getPinned: getPinnedProfileId, test: testRoute } },
        /**
         * Saved connection profiles of all kinds, without addresses and keys. These do not change the active connection.
         * `stack` is about what is on top of a profile, and is also used right away if the profile is in use.
         * Without the Connection Manager (`stack.isEnabled()` is false) stacks can be read, but a change is rejected.
         */
        connectionProfiles: {
            list: listProfileMetadata, get: getProfileMetadataById, save: saveProfile, setDescription: setProfileDescription, duplicate: duplicateProfile, delete: deleteProfile, export: exportProfilesById, import: importProfilesFromData,
            stack: { isEnabled: isConnectionManagerEnabled, get: getStack, add: addToProfileStack, remove: removeFromProfileStack, setEnabled: setStackedEnabled, getChoice: getStackChoice, choose: chooseInProfileStack, move: moveInProfileStack, savePartial: savePartialProfile, getSharedConnection, setSharedConnection },
        },
        accountStorage,
        chat,
        characters,
        groups,
        name1,
        name2,
        characterId: this_chid,
        groupId: selected_group,
        chatId: selected_group
            ? groups.find(x => x.id == selected_group)?.chat_id
            : (characters[this_chid]?.chat),
        getCurrentChatId,
        getRequestHeaders,
        reloadCurrentChat,
        renameChat,
        saveSettingsDebounced,
        onlineStatus: online_status,
        maxContext: Number(max_context),
        chatMetadata: chat_metadata,
        saveMetadataDebounced,
        streamingProcessor,
        eventSource,
        eventTypes: event_types,
        addOneMessage,
        deleteLastMessage,
        deleteMessage,
        generate: Generate,
        isGenerating,
        sendStreamingRequest,
        sendGenerationRequest,
        stopGeneration,
        tokenizers,
        getTextTokens,
        /** @deprecated Use getTokenCountAsync instead */
        getTokenCount,
        getTokenCountAsync,
        extensionPrompts: extension_prompts,
        setExtensionPrompt,
        updateChatMetadata,
        saveChat: saveChatConditional,
        openCharacterChat,
        openGroupChat,
        saveMetadata,
        sendSystemMessage,
        activateSendButtons,
        deactivateSendButtons,
        saveReply,
        substituteParams,
        substituteParamsExtended,
        SlashCommandParser,
        SlashCommand,
        SlashCommandArgument,
        SlashCommandNamedArgument,
        SlashCommandEnumValue,
        ARGUMENT_TYPE,
        executeSlashCommandsWithOptions,
        /** @deprecated Use SlashCommandParser.addCommandObject() instead */
        registerSlashCommand,
        /** @deprecated Use executeSlashCommandWithOptions instead */
        executeSlashCommands,
        timestampToMoment,
        /** @deprecated Handlebars for extensions are no longer supported. */
        registerHelper: () => { },
        /** @deprecated Use `macros.register(name, { handler, description })` from scripts/macros/macro-system.js instead. */
        registerMacro: MacrosParser.registerMacro.bind(MacrosParser),
        /** @deprecated Use `macros.registry.unregisterMacro(name)` from scripts/macros/macro-system.js instead. */
        unregisterMacro: MacrosParser.unregisterMacro.bind(MacrosParser),
        registerFunctionTool: ToolManager.registerFunctionTool.bind(ToolManager),
        unregisterFunctionTool: ToolManager.unregisterFunctionTool.bind(ToolManager),
        isToolCallingSupported: ToolManager.isToolCallingSupported.bind(ToolManager),
        canPerformToolCalls: ToolManager.canPerformToolCalls.bind(ToolManager),
        ToolManager,
        registerDebugFunction,
        /** @deprecated Use renderExtensionTemplateAsync instead. */
        renderExtensionTemplate,
        renderExtensionTemplateAsync,
        registerDataBankScraper: ScraperManager.registerDataBankScraper.bind(ScraperManager),
        /** @deprecated Use callGenericPopup or Popup instead. */
        callPopup,
        callGenericPopup,
        /** @deprecated Use loader.show instead. */
        showLoader,
        /** @deprecated Use loader.hide instead. */
        hideLoader,
        mainApi: main_api,
        extensionSettings: extension_settings,
        ModuleWorkerWrapper,
        getTokenizerModel,
        generateQuietPrompt,
        generateRaw,
        generateRawData,
        writeExtensionField,
        writeExtensionFieldBulk,
        getThumbnailUrl,
        selectCharacterById,
        messageFormatting,
        shouldSendOnEnter,
        isMobile,
        t,
        translate,
        getCurrentLocale,
        addLocaleData,
        tags,
        tagMap: tag_map,
        menuType: menu_type,
        createCharacterData: create_save,
        /** @deprecated Legacy snake-case naming, compatibility with old extensions */
        event_types: event_types,
        Popup,
        POPUP_TYPE,
        POPUP_RESULT,
        chatCompletionSettings: oai_settings,
        textCompletionSettings: textgenerationwebui_settings,
        powerUserSettings: power_user,
        getCharacters,
        getOneCharacter,
        getCharacterCardFields,
        getCharacterSource,
        importFromExternalUrl,
        importTags,
        uuidv4,
        humanizedDateTime,
        updateMessageBlock,
        appendMediaToMessage,
        ensureMessageMediaIsArray,
        getMediaDisplay,
        getMediaIndex,
        scrollChatToBottom,
        scrollOnMediaLoad,
        macros,
        messageFormatter: MessageFormatter,
        loader,
        /** Function tools: return a ToolResult from a tool to show images or HTML in the chat. */
        tools: {
            ToolResult,
        },
        /** The chat box: send a message and manage the files that go out with it. */
        chatInput: {
            send: sendChatInput,
            attachFiles,
            getFiles: getPendingFileAttachments,
            clearFiles: clearPendingFileAttachments,
        },
        /** Long-term memory: search it, add to it, and decide what a chat takes part in. Works, but stays empty, while the extension is off. */
        memory,
        /** Character cards as files: import them like files dropped on the page, and get the new avatar file names. */
        characterCards: {
            /** @param {File[]} files Card files: PNG, JSON, YAML, CHARX or BYAF */
            import: (files) => processDroppedFiles(files),
        },
        /** Actions in the wand menu, on a message and beside the chat input: add your own, or list what is there. */
        actions: {
            register: registerAction,
            list: listActions,
        },
        swipe: {
            left: swipe_left,
            right: swipe_right,
            to: swipe,
            show: showSwipeButtons,
            hide: hideSwipeButtons,
            refresh: refreshSwipeButtons,
            isAllowed: isSwipingAllowed,
            state: () => swipeState,
        },
        variables: {
            local: {
                get: getLocalVariable,
                set: setLocalVariable,
                del: deleteLocalVariable,
                add: addLocalVariable,
                inc: incrementLocalVariable,
                dec: decrementLocalVariable,
                has: existsLocalVariable,
            },
            global: {
                get: getGlobalVariable,
                set: setGlobalVariable,
                del: deleteGlobalVariable,
                add: addGlobalVariable,
                inc: incrementGlobalVariable,
                dec: decrementGlobalVariable,
                has: existsGlobalVariable,
            },
        },
        loadWorldInfo,
        saveWorldInfo,
        reloadWorldInfoEditor: reloadEditor,
        updateWorldInfoList,
        convertCharacterBook,
        getWorldInfoPrompt,
        getWorldInfoNames: () => Array.isArray(world_names) ? [...world_names] : [],
        CONNECT_API_MAP,
        getTextGenServer,
        extractMessageFromData,
        getPresetManager,
        getChatCompletionModel,
        printMessages,
        clearChat,
        ChatCompletionService,
        TextCompletionService,
        ConnectionManagerRequestService,
        updateReasoningUI,
        parseReasoningFromString,
        getReasoningTemplateByName,
        unshallowCharacter,
        unshallowGroupMembers,
        getExtensionManifest,
        openThirdPartyExtensionMenu,
        symbols: {
            ignore: IGNORE_SYMBOL,
        },
        constants: {
            unset: UNSET_VALUE,
        },
    };
}

export default getContext;
