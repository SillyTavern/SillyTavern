# Extensions (`public/scripts/extensions`)

## Overview
Built-in SillyTavern frontend extensions and shared extension runtime utilities. Each subdirectory packages a self-contained extension (`manifest.json`, `index.js`, templates, and stylesheets), while [shared.js](./shared.js) exposes shared multimodal image captioning, WebLLM wrapper helpers, and `ConnectionManagerRequestService` for dispatching inference requests through Connection Profiles.

## Interface
- `[shared.js:getMultimodalCaption]`: `async function getMultimodalCaption(base64Img, prompt) -> Promise<string>` routing image caption requests to OpenAI, Anthropic, Google/Vertex AI, Ollama, or OpenAI-compatible caption endpoints.
- `[shared.js:isWebLlmSupported]`: `function isWebLlmSupported() -> boolean` checking WebGPU (`'gpu' in navigator`) and the WebLLM extension (`'llm' in SillyTavern`).
- `[shared.js:generateWebLlmChatPrompt]`: `async function generateWebLlmChatPrompt(messages, params = {}) -> Promise<string>` delegating chat prompt generation to `SillyTavern.llm.generateChatPrompt`.
- `[shared.js:countWebLlmTokens]`: `async function countWebLlmTokens(text) -> Promise<number>` counting tokens via `SillyTavern.llm.countTokens` with fallback to `getTokenCountAsync`.
- `[shared.js:getWebLlmContextSize]`: `async function getWebLlmContextSize() -> Promise<number>` loading the active WebLLM model and returning its context size.
- `[shared.js:ConnectionManagerRequestService]`: Exported class providing `defaultSendRequestParams`, `getAllowedTypes()`, `sendRequest(profileId, prompt, maxTokens, custom, overridePayload)`, `constructPrompt(prompt, profileId, instructSettings)`, `getSupportedProfiles()`, `getProfile(profileId)`, `getProfileIcon(profileId?)`, `isProfileSupported(profile?)`, `validateProfile(profile?)`, and `handleDropdown(...)`.
- Built-in Extension Packages:
  - [Assets](./assets/README.md) (`./assets/README.md`) - Remote asset catalog browser and installer (`[index.js:init]`, `[index.js:MODULE_NAME]`).
  - [Attachments (Data Bank)](./attachments/README.md) (`./attachments/README.md`) - Data Bank attachment manager and `/db*` slash commands (`[index.js:init]`).
  - [Caption](./caption/README.md) (`./caption/README.md`) - Image and video captioning via local, Extras, Horde, or multimodal LLM APIs (`[index.js:init]`, `[index.js:MODULE_NAME]`).
  - [Connection Manager](./connection-manager/README.md) (`./connection-manager/README.md`) - Connection Profile management, `/profile*` commands, and transactional switching (`[index.js:init]`).
  - [Expressions](./expressions/README.md) (`./expressions/README.md`) - Emotion classification and single/Visual Novel sprite rendering (`[index.js:init]`, `[index.js:MODULE_NAME]`).
  - [Gallery](./gallery/README.md) (`./gallery/README.md`) - Per-character and per-group nanogallery2 media browser and viewer (`[index.js:init]`).
  - [Memory (Summarize)](./memory/README.md) (`./memory/README.md`) - Automatic and manual chat summarization and prompt injection (`[index.js:init]`, `[index.js:MODULE_NAME]`).
  - [Quick Reply](./quick-reply/README.md) (`./quick-reply/README.md`) - Quick Reply v2 automation, UI, and programmatic API (`[index.js:init]`, `[index.js:quickReplyApi]`, `[index.js:executeQuickReplyByName]`).
  - [Regex](./regex/README.md) (`./regex/README.md`) - LRU-cached regex script execution, presets, and debugger (`[index.js:init]`, `[engine.js:getRegexedString]`).
  - [Stable Diffusion](./stable-diffusion/README.md) (`./stable-diffusion/README.md`) - Multi-backend image/video generation, triggers, workflows, and `GenerateImage` tool (`[index.js:init]`, `[index.js:MODULE_NAME]`, `[index.js:SD_ProcessTriggers]`).
  - [Token Counter](./token-counter/README.md) (`./token-counter/README.md`) - Live tokenization inspector modal and `/count` command (`[index.js:init]`).
  - [Translate](./translate/README.md) (`./translate/README.md`) - Multi-provider chat and reasoning translation (`[index.js:init]`, `[index.js:translate]`).
  - [TTS](./tts/readme.md) (`./tts/readme.md`) - Multi-provider text-to-speech queue, AudioWorklet/Kokoro playback, and `/speak` (`[index.js:init]`, `[index.js:registerTtsProvider]`).

## Invariants
- `[shared.js:getMultimodalCaption]`: Enables reverse proxy only when `extension_settings.caption.multimodal_api` is in `['openai', 'anthropic', 'google', 'mistral', 'vertexai', 'xai', 'zai', 'moonshot']`, `allow_reverse_proxy` is truthy, and `oai_settings.reverse_proxy` passes `isValidUrl`.
- `[shared.js:throwIfInvalidModel]`: Validates required `secret_state[SECRET_KEYS.*]` credentials, Vertex AI credentials, Workers AI account ID, server URLs, `custom_url`, and model configuration before issuing caption requests; `[shared.js:getMultimodalCaption]` throws if `multimodal_api === 'custom'` while `isCustomConnectionTransition()` is true or when `!apiResult.ok`.
- `[shared.js:getMultimodalCaption]`: Resizes images > 2 MB for Google/OpenRouter/Mistral/Groq/Vertex AI and all images for OOBA/KoboldCpp to max 2048x2048 via `createThumbnail`, converts non-JPEG/PNG/WebP formats via `createThumbnail`, and routes strictly to `/api/google/caption-image`, `/api/anthropic/caption-image`, `/api/backends/text-completions/ollama/caption-image`, or `/api/openai/caption-image`.
- `[shared.js:isWebLlmSupported]`: Requires both `'gpu' in navigator` and `'llm' in SillyTavern`; `[shared.js:generateWebLlmChatPrompt]`, `[shared.js:countWebLlmTokens]`, and `[shared.js:getWebLlmContextSize]` throw if `!isWebLlmSupported()`.
- `[shared.js:ConnectionManagerRequestService.getAllowedTypes]`: Restricts Connection Manager requests to `'openai'` and `'textgenerationwebui'`.
- `[shared.js:ConnectionManagerRequestService.sendRequest]`: Throws when `'connection-manager'` is in `context.extensionSettings.disabledExtensions` (also enforced in `getSupportedProfiles` and `handleDropdown`; `getProfileIcon` returns `null`), validates profile existence (`getProfile`) and `CONNECT_API_MAP` mapping (`validateProfile`), requires `overridePayload.custom_connection` when `getProfileCustomConnection(profile) === null` for `'openai'`, and throws if `$(selector)` is empty in `handleDropdown`.

## Side Effects
- `[shared.js:getMultimodalCaption]`: Sends HTTP `POST` via `fetch()` with `getRequestHeaders()` to backend captioning endpoints.
- `[shared.js:isWebLlmSupported]`: Displays `toastr.error()` with click action opening `openThirdPartyExtensionMenu('https://github.com/SillyTavern/Extension-WebLLM')` and sets `'webllm_browser_warning_shown'` or `'webllm_extension_warning_shown'` in `sessionStorage`.
- `[shared.js:generateWebLlmChatPrompt]`, `[shared.js:countWebLlmTokens]`, `[shared.js:getWebLlmContextSize]`: Invoke `SillyTavern.llm` APIs (including `loadModel()`), log via `console.debug()`, and fall back to `getTokenCountAsync()`.
- `[shared.js:ConnectionManagerRequestService.sendRequest]` & `[shared.js:ConnectionManagerRequestService.constructPrompt]`: Dispatch inference and prompt construction via `context.ChatCompletionService` and `context.TextCompletionService`.
- `[shared.js:ConnectionManagerRequestService.handleDropdown]`: Mutates `<select>` DOM options, triggers `'change'`, subscribes to `CONNECTION_PROFILE_CREATED`, `CONNECTION_PROFILE_UPDATED`, and `CONNECTION_PROFILE_DELETED` on `context.eventSource`, and binds change listeners.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
