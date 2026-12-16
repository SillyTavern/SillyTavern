# Image Generation (Stable Diffusion) Extension

## Overview
SillyTavern extension (`Image Generation`, `MODULE_NAME = 'sd'`, `loading_order: 10`) that orchestrates text-to-image and text-to-video generation across 24 local and cloud backends, interactive message triggers, LLM prompt generation, multimodal portrait captioning, message attachment generation/swipes, ComfyUI workflow editing, and function-tool / slash-command invocation. Activated via `[manifest.json:hooks]` (`activate: "init"`) and registers `[manifest.json:generate_interceptor]` (`SD_ProcessTriggers`).

## Interface
- Exports & globals (`index.js`):
  - `[index.js:MODULE_NAME]` (`'sd'`), `[index.js:init]` (activation hook), `[index.js:SD_ProcessTriggers]` (`globalThis.SD_ProcessTriggers = processTriggers`).
  - Key enums/configs: `[index.js:sources]` (24 backends: `extras`, `horde`, `auto`, `sdcpp`, `novel`, `vlad`, `openai`, `aimlapi`, `comfy`, `togetherai`, `drawthings`, `pollinations`, `stability`, `huggingface`, `chutes`, `electronhub`, `nanogpt`, `bfl`, `falai`, `xai`, `google`, `zai`, `openrouter`, `workersai`), `[index.js:comfyTypes]`, `[index.js:initiators]`, `[index.js:generationMode]`, `[index.js:defaultSettings]`, `[index.js:resolutionOptions]`.
- Generation pipeline & prompt construction (`index.js`):
  - `[index.js:processTriggers]`, `[index.js:generatePicture]`, `[index.js:getPrompt]`, `[index.js:sendGenerationRequest]`, `[index.js:refinePrompt]`, `[index.js:generatePrompt]`, `[index.js:generateFreeModePrompt]`, `[index.js:generateMultimodalPrompt]`, `[index.js:processReply]`, `[index.js:getRawLastMessage]`, `[index.js:combinePrefixes]`.
  - Backend generators: `[index.js:generateAutoImage]`, `[index.js:generateSdcppImage]`, `[index.js:generateDrawthingsImage]`, `[index.js:generateNovelImage]`, `[index.js:generateOpenAiImage]`, `[index.js:generateAimlapiImage]`, `[index.js:generateComfyImageCommon]`, `[index.js:generateComfyImage]`, `[index.js:generateComfyRunPodImage]`, `[index.js:generateTogetherAIImage]`, `[index.js:generatePollinationsImage]`, `[index.js:generateExtrasImage]`, `[index.js:generateStabilityImage]`, `[index.js:generateHordeImage]`, `[index.js:generateHuggingFaceImage]`, `[index.js:generateChutesImage]`, `[index.js:generateElectronHubImage]`, `[index.js:generateNanoGPTImage]`, `[index.js:generateBflImage]`, `[index.js:generateXAIImage]`, `[index.js:generateFalaiImage]`, `[index.js:generateGoogleImage]`, `[index.js:generateZaiImage]`, `[index.js:generateOpenRouterImage]`, `[index.js:generateWorkersAIImage]`.
- Settings, model/option loaders & Comfy workflow management (`index.js`):
  - `[index.js:loadSettings]`, `[index.js:loadSettingOptions]`, `[index.js:loadModels]`, `[index.js:loadSamplers]`, `[index.js:loadSchedulers]`, `[index.js:loadVaes]`, `[index.js:loadComfyWorkflows]`, `[index.js:validateAutoUrl]`, `[index.js:validateSdcppUrl]`, `[index.js:validateDrawthingsUrl]`, `[index.js:validateVladUrl]`, `[index.js:validateComfyUrl]`, `[index.js:validateComfyRunPodUrl]`, `[index.js:onComfyOpenWorkflowEditorClick]`, `[index.js:onComfyNewWorkflowClick]`, `[index.js:onComfyDeleteWorkflowClick]`, `[index.js:onComfyRenameWorkflowClick]`.
- Chat buttons, swipes, slash commands, tools & macros (`index.js`):
  - `[index.js:addSDGenButtons]`, `[index.js:sdMessageButton]`, `[index.js:generateMediaSwipe]`, `[index.js:onImageSwiped]`, `[index.js:sendMessage]`, `[index.js:isValidState]`, `[index.js:applyCommandArguments]`, `[index.js:registerFunctionTool]`.
  - Slash commands registered in `[index.js:init]`: `/imagine` (`sd`, `img`, `image`), `/imagine-source` (`sd-source`, `img-source`), `/imagine-style` (`sd-style`, `img-style`), `/imagine-comfy-workflow` (`icw`).
  - Macros registered in `[index.js:init]`: `charPrefix`, `charNegativePrefix`.
  - Function tool registered by `[index.js:registerFunctionTool]`: `GenerateImage`.
- Templates & styles: `[settings.html]` (source-gated `[data-sd-source]`, model-gated `[data-sd-model]`, comfy-gated `[data-sd-comfy-type]` controls), `[button.html]`, `[dropdown.html]`, `[comfyWorkflowEditor.html]`, `[style.css]`.

## Invariants
- `[index.js:processTriggers]`: Ignores `quiet` generations and suppresses natural-language trigger matching when `extension_settings.sd.function_tool && ToolManager.isToolCallingSupported()` is true or `interactive_mode` is disabled.
- `[index.js:isValidState]`: Gates generation on source-specific prerequisites (`modules.includes('sd')` for `extras`, configured backend URLs, `SECRET_KEYS.*` entries in `secret_state`, and `oai_settings.workers_ai_account_id` for `workersai`), returning `false` on unknown sources.
- `[index.js:generatePicture]`, `[index.js:generateMediaSwipe]`, `[index.js:init]` (`/imagine`): Always restore mutated temporary dimensions (`[index.js:restoreOriginalDimensions]`), `original_seed`, and command-overridden `extension_settings.sd` fields inside `finally` blocks, and abort early if `getCurrentChatId()` changes mid-generation (`[index.js:sendGenerationRequest]`).
- `[index.js:getNovelParams]`, `[index.js:generateBflImage]`, `[index.js:generateFalaiImage]`, `[index.js:generateOpenAiImage]`, `[index.js:generateStabilityImage]`, `[index.js:generateGoogleImage]`, `[index.js:generateZaiImage]`, `[index.js:generateAimlapiImage]`: Enforce backend-specific dimension rounding/clamping, prompt length truncation, and NovelAI `novel_anlas_guard` limits (`MAX_STEPS = 28`, `MAX_PIXELS = 1024 * 1024`).
- `[index.js:generateComfyImageCommon]`: Replaces `%user_avatar%` and `%char_avatar%` placeholders with fetched base64 avatars (falling back to `[index.js:PNG_PIXEL]`), generates a random positive seed when `seed < 0`, and substitutes built-in and custom `comfy_placeholders`.
- `[index.js:onChatChanged]`, `[index.js:onCharacterPromptShareInput]`, `[index.js:init]` (`getMacroValue`): Character-specific prefixes and card-embedded `sd_character_prompt` sharing are disabled when `this_chid === undefined || selected_group`.
- `[index.js:onImageSwiped]`: Only triggers overswipe generation when `direction === SWIPE_DIRECTION.RIGHT`, `powerUserSettings.image_overswipe === IMAGE_OVERSWIPE.GENERATE`, and `media_index === media.length - 1`.

## Side Effects
- Network calls: Issues `POST` / `GET` requests to `/api/sd/*`, `/api/horde/*`, `/api/novelai/generate-image`, `/api/openai/generate-{image,video}`, `/api/google/generate-{image,video}`, `/api/openrouter/*`, Extras (`doExtrasFetch`), avatar URLs, and template assets.
- Settings & character data mutations: Initializes/updates `extension_settings.sd` (`saveSettingsDebounced()`), writes `sd_character_prompt` via `writeExtensionField`, and sets `accountStorage` key `imageSwipeNoticeShown`.
- Remote backend mutations: `[index.js:updateAutoRemoteModel]` and `[index.js:updateExtrasRemoteModel]` switch active models on remote WebUI/Extras servers; ComfyUI handlers save, rename, and delete workflows on the server.
- Chat & file system mutations: Saves generated images/videos via `saveBase64AsFile`, appends/updates `context.chat` messages and `extra.media` attachments (`[index.js:sendMessage]`, `[index.js:sdMessageButton]`, `context.saveChat()`).
- DOM, events, commands, tools & macros: Mounts `#sd_gen`, `#sd_dropdown` (via `Popper`), and `#sd_container` controls; emits `SD_PROMPT_PROCESSING`, `FORCE_SET_BACKGROUND`, `MESSAGE_RECEIVED`, `CHARACTER_MESSAGE_RENDERED` and subscribes to `EXTRAS_CONNECTED`, `CHAT_CHANGED`, `IMAGE_SWIPED`, `SECRET_WRITTEN`, `SECRET_DELETED`, `SECRET_ROTATED` on `eventSource`; registers slash commands, `GenerateImage` tool, and `charPrefix`/`charNegativePrefix` macros.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
