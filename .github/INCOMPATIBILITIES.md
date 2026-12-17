# Incompatibilities with SillyTavern

Everything listed here works in SillyTavern 1.19.1 but not in OniTavern. Each entry names what to use instead.

## Extensions

| Removed | Use instead |
|---|---|
| `hideChatMessage` and `unhideChatMessage` in `scripts/chats.js` | `hideChatMessageRange` |
| `formatInstructModeSystemPrompt` in `scripts/instruct-mode.js` | The system prompt as is; the function returned its input unchanged. |
| `setScenarioOverride`, `appendImageToMessage` and `getMaxContextSize` exported from `script.js` | `setCharacterSettingsOverrides`, `appendMediaToMessage` and `getMaxPromptTokens` |
| `tag_filter_type.group_member` in `scripts/tags.js` | `tag_filter_type.group_candidates_list` |
| `scripts/f-localStorage.js` (`SaveLocal`, `LoadLocal`, `LoadLocalBool`, `CheckLocal`, `ClearLocal`) | `localStorage`, or `accountStorage` from `scripts/util/AccountStorage.js` |
| The jQuery Cookie plugin (`$.cookie`, `$.removeCookie`) is no longer loaded | `document.cookie`, or bundle the plugin with your extension. |
| `scripts/horde.js` (`horde_settings`, `MIN_LENGTH`, `checkHordeStatus`, `getStatusHorde`, `adjustHordeGenerationParams`, `generateHorde`, `getHordeModels`, `loadHordeSettings`, `isHordeGenerationNotAllowed`, `initHorde`), because AI Horde is no longer supported | Nothing for AI Horde. To generate text, use `generateRaw` or `generateQuietPrompt` from `script.js`, which use the API the user has selected. |
| The `koboldhorde` main API. `changeMainAPI('koboldhorde')` now switches to Chat Completion, `generateRaw({ api: 'koboldhorde' })` and `getGenerateUrl('koboldhorde')` throw, `extractMessageFromData(data, 'koboldhorde')` returns an empty string, and `getPresetManager('koboldhorde')` returns `null` | `openai` (Chat Completion) or `textgenerationwebui` (Text Completion) |
| `CONNECT_API_MAP.horde` (also in `SillyTavern.getContext()`), so `/api horde` fails and connection profiles saved for AI Horde can no longer be applied | Any other API in `CONNECT_API_MAP` |
| `SECRET_KEYS.HORDE` in `scripts/secrets.js`, and the `horde` source of `resolveSecretKey()` | Nothing; AI Horde keys are no longer used. |
| The `horde` source of the Image Generation extension (`extension_settings.sd.source`), with the `sd_horde_nsfw`, `sd_horde_sanitize` and `sd_horde_karras` controls | Another image source, such as `auto` (Stable Diffusion Web UI) |
| The `horde` source of the Image Captioning extension (`extension_settings.caption.source`) | `local` or `multimodal` |
| The AI Horde elements of the page: the API connection block (`#kobold_horde`, `#kobold_horde_block`, `#horde_api_key`, `#horde_api_key_button`, `#horde_kudos`, `#horde_model`, `#horde_refresh`, `#horde_trusted_workers_only`, `#horde_auto_adjust_context_length`, `#horde_auto_adjust_response_length`, `#adjustedHordeParams`) | The Text Completion or Chat Completion elements |
| `scripts/kai-settings.js` (`kai_settings`, `kai_flags`, `koboldai_settings`, `koboldai_setting_names`, `formatKoboldUrl`, `loadKoboldSettings`, `getKoboldGenerationData`, `generateKoboldWithStreaming`, `setKoboldFlags`, `getStatusKobold`, `initKoboldSettings`), because KoboldAI Classic is no longer supported | Text Completion with the KoboldCpp type: `textgenerationwebui_settings` and `getTextGenServer()` in `scripts/textgen-settings.js`. To generate text, use `generateRaw` or `generateQuietPrompt` from `script.js`. |
| `koboldai_settings` and `koboldai_setting_names` exported from `script.js` | Nothing; KoboldAI Classic presets are no longer loaded. Text Completion presets are in `textgenerationwebui_presets` and `textgenerationwebui_preset_names` in `scripts/textgen-settings.js`. |
| The `kobold` main API (KoboldAI Classic). `changeMainAPI('kobold')` now switches to Chat Completion, `generateRaw({ api: 'kobold' })` and `getGenerateUrl('kobold')` throw, `extractMessageFromData(data, 'kobold')` returns an empty string, and `getPresetManager('kobold')` returns `null` | `textgenerationwebui` (Text Completion) with the `koboldcpp` type |
| `CONNECT_API_MAP.kobold` (also in `SillyTavern.getContext()`), so `/api kobold` fails and connection profiles saved for KoboldAI Classic can no longer be applied | `CONNECT_API_MAP.koboldcpp` (or its alias `kcpp`) |
| `tokenizers.API_KOBOLD` (ID 10) in `scripts/tokenizers.js`. Passing 10 to `getTextTokens` or the other tokenizer functions now logs an unknown tokenizer. | `tokenizers.API_TEXTGENERATIONWEBUI` or `tokenizers.API_CURRENT`, which use the KoboldCpp tokenizer when Text Completion is set to KoboldCpp |
| `power_user.relaxed_api_urls` and its "Relaxed API URLs" checkbox (`#relaxed_api_urls`). Only KoboldAI Classic URLs used it. | Nothing |
| The KoboldAI Classic elements of the page: the API connection block (`#kobold_api`, `#api_url_text`, `#api_button`, `#koboldcpp_hint`), the presets block (`#kobold_api-presets`, `#settings_preset`), the streaming checkbox (`#streaming_kobold_block`, `#streaming_kobold`) and the samplers block (`#kobold_api-settings`, with `#temp`, `#top_k`, `#top_p`, `#typical_p`, `#min_p`, `#top_a`, `#tfs`, `#rep_pen`, `#rep_pen_range`, `#rep_pen_slope`, `#mirostat_*_kobold`, `#use_default_badwordsids`, `#seed_kobold`, `#grammar`, `#kobold_order`, `#samplers_order_recommended` and their `_counter` inputs) | The Text Completion elements, such as `#koboldcpp_api_url_text`, `#api_button_textgenerationwebui` and the `*_textgenerationwebui` samplers |
| `scripts/nai-settings.js` (`nai_settings`, `novelai_settings`, `novelai_setting_names`, `setNovelData`, `getKayraMaxContextTokens`, `getNovelMaxResponseTokens`, `convertNovelPreset`, `getNovelTier`, `getNovelAnlas`, `getNovelUnlimitedImageGeneration`, `loadNovelSubscriptionData`, `loadNovelPreset`, `loadNovelSettings`, `getNovelGenerationData`, `adjustNovelInstructionPrompt`, `generateNovelWithStreaming`, `parseNovelAILogprobs`, `getStatusNovel`, `initNovelAISettings`), because NovelAI is no longer supported | Nothing for NovelAI. To generate text, use `generateRaw` or `generateQuietPrompt` from `script.js`, which use the API the user has selected. |
| `nai_settings`, `novelai_settings` and `novelai_setting_names` exported from `script.js` | Nothing; NovelAI settings and presets are no longer loaded. |
| The `novel` main API (NovelAI). `changeMainAPI('novel')` now switches to Chat Completion, `generateRaw({ api: 'novel' })` and `getGenerateUrl('novel')` throw, `extractMessageFromData(data, 'novel')` returns an empty string, `getPresetManager('novel')` returns `null`, and `getTokenizerBestMatch('novel')` no longer picks a NerdStash tokenizer | `openai` (Chat Completion) or `textgenerationwebui` (Text Completion) |
| `CONNECT_API_MAP.novel` (also in `SillyTavern.getContext()`), so `/api novel` fails and connection profiles saved for NovelAI can no longer be applied | Any other API in `CONNECT_API_MAP` |
| `SECRET_KEYS.NOVEL` in `scripts/secrets.js`, and the `novel` main API case of `resolveSecretKey()` | Nothing; NovelAI keys are no longer used. |
| `tokenizers.NERD` (ID 4) and `tokenizers.NERD2` (ID 5) in `scripts/tokenizers.js`. Passing 4 or 5 to `getTextTokens` or the other tokenizer functions now logs an unknown tokenizer. | `tokenizers.LLAMA3`, which NovelAI's newest model used, or `tokenizers.BEST_MATCH` |
| The `naiPreamble` field of the data passed to `GENERATE_BEFORE_COMBINE_PROMPTS` listeners | Nothing; the NovelAI preamble is no longer added to the prompt. |
| `NovelTtsProvider` in `scripts/extensions/tts/novel.js`, and the `Novel` provider of the TTS extension | Another TTS provider, such as `System` |
| The `novel` source of the Image Generation extension (`extension_settings.sd.source`), with the `sd_novel_anlas_guard`, `sd_novel_view_anlas`, `sd_novel_sm`, `sd_novel_sm_dyn`, `sd_novel_decrisper` and `sd_novel_variety_boost` controls | Another image source, such as `auto` (Stable Diffusion Web UI) |
| The NovelAI elements of the page: the API connection block (`#novel_api`, `#api_key_novel`, `#model_novel_select`, `#api_button_novel`), the presets block (`#novel_api-presets`, `#settings_preset_novel`), the streaming checkbox (`#streaming_novel_block`, `#streaming_novel`), the AI module block (`#ai_module_block_novel`, `#nai_prefix`), the samplers block (`#range_block_novel`, with the `*_novel` sliders and their `*_counter_novel` inputs, `#phrase_rep_pen_novel`, `#nai_preamble_textarea`, `#nai_preamble_restore`, `#nai_banned_tokens`, `#logit_bias_novel` and `#novelai_logit_bias_new_entry`), the sampler order block (`#novel_api-settings`, `#novel_order`) and the NerdStash options of `#tokenizer` | The Text Completion or Chat Completion elements |
| The `extras` source of the Image Captioning extension (`extension_settings.caption.source`), because the SillyTavern Extras API is no longer supported | `local` or `multimodal` |
| The Extras classifier API of the Character Expressions extension (`extension_settings.expressions.api` value `1`), with the offline mode hint (`.offline_mode`) shown while the Extras API was not connected. Passing `1` as the API to `getExpressionLabel` in `scripts/extensions/expressions/index.js` now shows "Invalid API selected" and returns an empty string. | `0` (local), `2` (Main API), `3` (WebLLM) or `99` (none) |
| The `extras` source of the Summarize extension (`extension_settings.memory.source`), which used the Extras `summarize` module and counted tokens with the GPT-2 tokenizer against a fixed 960-token budget | `main` or `webllm` |
| The `extras` source of the Image Generation extension (`extension_settings.sd.source`), and `extension_settings.sd.horde_karras`, which only that source still read | Another image source, such as `auto` (Stable Diffusion Web UI) |
| The `extras` source and the `extras` summary source of the Vector Storage extension (`extension_settings.vectors.source` and `extension_settings.vectors.summary_source`) | Another vectorization source, such as `transformers`; the `main` or `webllm` summary source |
| `CoquiTtsProvider` in `scripts/extensions/tts/coqui.js`, the `Coqui` provider of the TTS extension, and its model lists `coqui_api_models_settings.json` and `coqui_api_models_settings_full.json` | Another TTS provider, such as `System`, or `XTTSv2` or `AllTalk` for Coqui XTTS voices |
| The `extras` provider of the Edge TTS provider (`extension_settings.tts.Edge.provider`) and its "Provider" select (`#edge_tts_provider`) | The Edge TTS server plugin (`plugin`), now the only provider |
| The Silero and XTTSv2 TTS providers no longer switch their endpoint to the Extras API's `/api/tts` when the Extras API is connected, and Silero, XTTSv2 and AllTalk no longer send the Extras API key as a bearer token | Enter the URL of your Silero, XTTS or AllTalk server in the provider settings. |
| The "Smart Context" prompt slot for `setExtensionPrompt('chromadb', …)` | Nothing, in most cases. In Chat Completion the text is now handled like any other extension prompt: its position (before the prompt, in the prompt, or injected at a chat depth), role and filter all apply, and it no longer has its own slot or its own line in the prompt itemization. |
| `doExtrasFetch`, `getApiUrl` and `modules` exported from `scripts/extensions.js`, because the SillyTavern Extras API is no longer supported. **An extension that imports any of these by name, such as `import { doExtrasFetch, modules } from '../../../extensions.js'`, does not load at all**, even if it never calls them: a static import of a name that a module does not export fails the whole extension. | `fetch` with the address of the service you want to call; for `modules`, nothing, because no Extras modules are ever available. To keep one extension working in both SillyTavern and OniTavern, import the module as a namespace (`import * as extensions from '../../../extensions.js'`) and check that `extensions.doExtrasFetch` exists before you call it. |
| The `apiUrl`, `apiKey` and `autoConnect` keys of `extension_settings` (also `SillyTavern.getContext().extensionSettings`), which held the Extras API address, its API key and the auto-connect setting. They are deleted from saved settings when they load. | Nothing |
| The `requires` field of an extension's `manifest.json`, which listed the Extras API modules the extension needed. A third-party extension whose `requires` is not empty no longer loads: the extension manager shows that it requires the SillyTavern Extras API, which OniTavern does not support. An empty list is ignored. Built-in manifests no longer have the field, so read it as `manifest.requires ?? []`. | Drop `requires` from the manifest once the extension no longer needs the Extras API. To require another extension, use `dependencies`. |
| The `optional` field of an extension's `manifest.json`, which listed Extras API modules the extension could use. It is ignored, and the extension manager no longer shows missing optional modules. | Nothing |
| `event_types.EXTRAS_CONNECTED` (`extras_connected`) in `scripts/events.js`, also `SillyTavern.getContext().eventTypes.EXTRAS_CONNECTED`. It was emitted with the list of Extras modules after connecting to the Extras API. Registering a listener with `event_types.EXTRAS_CONNECTED` now only logs "Cannot listen to undefined event", and the listener never runs. | Nothing. To run code once extensions have loaded, listen for `event_types.EXTENSION_SETTINGS_LOADED` or `event_types.APP_READY`. |
| The `globalThis.rvcVoiceConversion(audio, characterName, text)` hook of the TTS extension, which passed generated speech through the Extras API's RVC module when `extension_settings.rvc.enabled` was set | Nothing. Use the voice conversion of your TTS server, such as AllTalk's RVC settings. |
| `extension_settings.rvc` and `extension_settings.chromadb` (also in `SillyTavern.getContext().extensionSettings`), the settings of the RVC and Smart Context (ChromaDB) extensions, which needed the Extras API. They are deleted from saved settings when they load. | Nothing. An extension that kept its own settings under either key must use a key of its own. |
| The Extras API block of the Extensions panel (`#extensions_status`, `#extensions_autoconnect`, `#extensions_url`, `#extensions_api_key`, `#extensions_connect`, `.extensions_url_block`), and the settings containers `#rvc_container` and `#chromadb_container` | `#extensions_settings` or `#extensions_settings2` to add an extension's settings |
| Smooth streaming (`SmoothEventSourceStream`, and `getEventSourceStream()` when smooth streaming is on, in `scripts/sse-stream.js`) no longer splits events whose data is `{ "token": "…" }`, the stream format of NovelAI and KoboldAI Classic. Such events pass through unchanged, as one chunk. | Send OpenAI-style events (`choices[0].text` or `choices[0].delta.content`), which are still split. |
| `SillyTavern.libs.chevrotain` (bundled in `lib.js`) is Chevrotain 13 instead of 11. On the end-of-input token, tokens inserted by error recovery and empty CST nodes, the missing location properties (`startOffset`, `startLine`, `endColumn` and the others) are `-1` instead of `NaN`, and `computeContentAssist()` and `getNextPossibleTokenTypes()` are gone. | Check a location with `token.startOffset === -1` (or `< 0`) instead of `Number.isNaN()`. Recognize the end of input with `tokenMatcher(token, EOF)`, which still works. |
| `extractTextFromPDF()` in `scripts/utils.js` parses in a Web Worker and no longer loads `lib/pdf.worker.min.mjs` on the page, so it no longer sets the `window.pdfjsWorker` global. `window.pdfjsLib` is still set. | `const { WorkerMessageHandler } = await import('/lib/pdf.worker.min.mjs')` if an extension needs the worker module on the page. |
| The "Use secondary URL" checkboxes of the Image Captioning and Vector Storage extensions (`#caption_altEndpoint_enabled`, `#vector_altEndpointUrl_enabled`) and their settings (`extension_settings.caption.alt_endpoint_enabled` and `alt_endpoint_url`, `extension_settings.vectors.use_alt_endpoint` and `alt_endpoint_url`). Their local sources (Ollama, llama.cpp, vLLM, KoboldCpp and, for captioning, Text Generation WebUI) no longer fall back to the server URL saved in the Text Completion settings. | `extension_settings.caption.server_url` and `extension_settings.vectors.server_url`, now always used for those sources |
| The `ollama_current` and `vllm_current` models of the Image Captioning extension (`extension_settings.caption.multimodal_model`), which used the model selected in the Text Completion settings | `ollama_custom` with `extension_settings.caption.ollama_custom_model`, and `vllm_custom` with `extension_settings.caption.vllm_model` |
| `initTextGenModels()` in `scripts/textgen-models.js` no longer fills and sets up the OpenRouter provider and quantization selects and the NanoGPT provider select. The provider helpers `syncOpenRouterProvidersForModel`, `updateOpenRouterProvidersWarning`, `syncNanoGptProvidersForModel` and `updateNanoGptProvidersWarning` moved to `scripts/model-providers.js`; `scripts/textgen-models.js` still re-exports them. | `initModelProviderSelects()` in `scripts/model-providers.js`, which the app already calls at startup |
| `SillyTavern.getContext().maxContext` returned the Text Completion context size even when Chat Completion was selected. It now returns the context size of the selected API. | `getMaxContextTokens()` from `script.js` returns the same value. |

## Server plugins

A plugin that imports any of these fails to load.

| Removed | Use instead |
|---|---|
| `setConfigValue` in `src/util.js` | Nothing; it did nothing. Configuration is read-only, so set environment variables instead. |
| `makeHttp2Request` in `src/util.js` | `fetch` or `node-fetch`, or `node:http2` if you need HTTP/2 |
| `jsonParser` and `urlencodedParser` in `src/express-common.js` | Nothing; they did nothing. Request bodies are already parsed for every route. |
| `deleteSecret(directories, key)` in `src/endpoints/secrets.js` | `new SecretManager(directories).deleteSecret(key, null)` |
| `readSecretState(directories)` in `src/endpoints/secrets.js` | `new SecretManager(directories).getSecretState()`, which returns, for each key, a list of masked secrets or `null` rather than `true`/`false`. |
| `convertClaudePrompt` in `src/prompt-converters.js` | None. Claude uses the Messages API. |
| `src/endpoints/horde.js` and its `router` | Nothing; AI Horde is no longer supported. |
| `SECRET_KEYS.HORDE` in `src/endpoints/secrets.js` | Nothing. The `api_key_horde` secret is no longer read, and is deleted at startup. |
| `USER_DIRECTORY_TEMPLATE.koboldAI_Settings` in `src/constants.js`, so the user directory lists from `src/users.js` (such as `request.user.directories`) no longer have `koboldAI_Settings`, and the `KoboldAI Settings` folder is no longer created | Nothing; KoboldAI Classic presets are no longer used. Text Completion presets are in `textGen_Settings`. |
| `CONTENT_TYPES.KOBOLD_PRESET` (`kobold_preset`) in `src/endpoints/content-manager.js` | `CONTENT_TYPES.TEXTGEN_PRESET` |
| `src/endpoints/novelai.js` and its `router` | Nothing; NovelAI is no longer supported. |
| `SECRET_KEYS.NOVEL` in `src/endpoints/secrets.js` | Nothing. The `api_key_novel` secret is no longer read, and is deleted at startup. |
| `USER_DIRECTORY_TEMPLATE.novelAI_Settings` in `src/constants.js`, so the user directory lists from `src/users.js` (such as `request.user.directories`) no longer have `novelAI_Settings`, and the `NovelAI Settings` folder is no longer created | Nothing; NovelAI presets are no longer used. |
| `CONTENT_TYPES.NOVEL_PRESET` (`novel_preset`) in `src/endpoints/content-manager.js` | `CONTENT_TYPES.TEXTGEN_PRESET` or `CONTENT_TYPES.OPENAI_PRESET` |
| The `nerdstash` and `nerdstash_v2` entries of `sentencepieceTokenizers` in `src/endpoints/tokenizers.js`, so `getSentencepiceTokenizer('nerdstash')` and `getSentencepiceTokenizer('nerdstash_v2')` return `null`, and the model files `src/tokenizers/nerdstash.model` and `src/tokenizers/nerdstash_v2.model` | Another tokenizer in `sentencepieceTokenizers` or `webTokenizers`, or ship the model file with your plugin |
| `src/vectors/extras-vectors.js` (`getExtrasVector`, `getExtrasBatchVector`), because the SillyTavern Extras API is no longer supported | Another embedding source in `src/vectors/`, such as `getTransformersVector` and `getTransformersBatchVector` in `src/vectors/embedding.js` |
| `src/middleware/multerMonkeyPatch.js` (default export) | Nothing. Uploaded file names in `request.file.originalname` are already decoded as UTF-8. |

These npm packages are no longer dependencies of OniTavern. A plugin that imports one from OniTavern's `node_modules` must use the replacement, or declare the package in its own `package.json` and install it.

| Removed package | Use instead |
|---|---|
| `crc` | `crc32` from `node:zlib` |
| `form-data` | The built-in `FormData`, with `new Blob([buffer])` for data in memory or `await fs.openAsBlob(path)` for a file. Pass the file name as the third argument of `append`, and do not set the multipart headers yourself. Another dependency may still install `form-data`, but do not rely on that. |
| `ws` | The built-in `WebSocket` for a client. For a WebSocket server, install `ws` in your plugin. |
| `@zeldafan0225/ai_horde` | Install it in your plugin, or call the AI Horde REST API with `fetch`. |
| `body-parser` | `express.json()` and `express.urlencoded()`. Request bodies are already parsed for every route. |
| `cookie-parser` | Install it in your plugin. |
| `iconv-lite` | `TextDecoder` and `TextEncoder`, or install it in your plugin. Another dependency may still install `iconv-lite`, but do not rely on that. |
| `ip-regex` | `net.isIP()`, `net.isIPv4()` or `net.isIPv6()` from `node:net` |
| `command-exists` | `isSystemGitAvailable()` from `src/git/client.js` to check for Git, or `spawnSync(command, ['--version'])` from `node:child_process` for another program. |

These npm packages are still dependencies, but at a new major version with a different API. A plugin that imports one from OniTavern's `node_modules` gets the new version.

| Package | What changed | Use instead |
|---|---|---|
| `simple-git` 3 → 4 | The default export is gone, so `import simpleGit from 'simple-git'` fails to load. Abbreviated options such as `--conf` throw, and Git no longer sees `GIT_*` environment variables set outside the call. | `import { simpleGit } from 'simple-git'`, full option names, and `simpleGit({ allowEnvironment: [...] })` for a variable Git must see. |
| `archiver` 7 → 8 | It is ESM only, and the `archiver(format)` factory is gone. | `new ZipArchive(options)` or `new TarArchive(options)` with `import { ZipArchive } from 'archiver'`. |
| `helmet` 8 → 9 | Options that a middleware does not take now throw, and Content Security Policy values must be strings, arrays or sets. | Pass only the documented options. |
| `@jimp/*` 1 → 2, also behind `Jimp` in `src/jimp.js` | Invalid input now throws, such as a crop rectangle entirely outside the image or an invalid CSS color. Several methods give different pixels, `pHash` and `hash` values change, and opaque PNGs are written without an alpha channel. | See Jimp's [migration guide](https://jimp-dev.github.io/jimp/guides/migrate-to-v2/). Recompute stored hashes. |
| `open` 10 → 11 | It rejects when the browser cannot be opened, where it used to resolve. | Wrap the call in `try`/`catch`. |
| `rate-limiter-flexible` 5 → 11 | `points` and `duration` are required when creating a limiter. | Pass both. |
| `yargs` 17 → 18 | It is ESM only, and the shared `yargs.argv` instance is gone. | `yargs(hideBin(process.argv))` with `import yargs from 'yargs'` and `import { hideBin } from 'yargs/helpers'`. |

## HTTP endpoints

| Removed | Use instead |
|---|---|
| Everything under `/api/horde/`: `text-workers`, `text-models`, `status`, `cancel-task`, `task-status`, `generate-text`, `sd-samplers`, `sd-models`, `caption-image`, `user-info` and `generate-image` | Nothing; AI Horde is no longer supported. |
| `POST /api/backends/kobold/generate` and `POST /api/backends/kobold/status` (KoboldAI Classic). `/api/backends/kobold/embed` and `/api/backends/kobold/transcribe-audio` are kept. | `POST /api/backends/text-completions/generate` and `POST /api/backends/text-completions/status` with `api_type: "koboldcpp"` and `api_server` set to the KoboldCpp URL without `/api` |
| `POST /api/tokenizers/remote/kobold/count` | `POST /api/tokenizers/remote/textgenerationwebui/encode` with `api_type: "koboldcpp"` and `url` set to the KoboldCpp URL |
| The `koboldai_settings` and `koboldai_setting_names` fields of the `POST /api/settings/get` response | Nothing; KoboldAI Classic presets are no longer loaded. |
| `apiId: "kobold"` in `POST /api/presets/save`, `POST /api/presets/delete` and `POST /api/presets/restore`, which now answer 400 or find no preset | `apiId: "textgenerationwebui"` |
| Everything under `/api/novelai/`: `status`, `generate`, `generate-image` and `generate-voice` | Nothing; NovelAI is no longer supported. |
| `POST /api/tokenizers/nerdstash/encode`, `/api/tokenizers/nerdstash/decode`, `/api/tokenizers/nerdstash_v2/encode` and `/api/tokenizers/nerdstash_v2/decode` | Another tokenizer endpoint, such as `POST /api/tokenizers/llama3/encode` |
| The `novelai_settings` and `novelai_setting_names` fields of the `POST /api/settings/get` response | Nothing; NovelAI presets are no longer loaded. |
| `apiId: "novel"` in `POST /api/presets/save`, `POST /api/presets/delete` and `POST /api/presets/restore`, which now answer 400 or find no preset | `apiId: "textgenerationwebui"` or `apiId: "openai"` |
| `source: "extras"` in `POST /api/vector/query`, `/api/vector/query-multi`, `/api/vector/insert`, `/api/vector/list` and `/api/vector/delete`, which now answer 400, and the `extrasUrl` and `extrasKey` fields of those requests. `POST /api/vector/purge` and `POST /api/vector/purge-all` still delete vectors stored for the `extras` source. | Another `source`, such as `transformers` |

Every multipart (`multipart/form-data`) upload now rejects a field name nested more than 10 levels deep (`a[b][c]…`) or with an array index above 1000 (`a[1001]`), and the request fails. Flatten such fields or send the data as JSON.

## Slash commands

| Removed | Use instead |
|---|---|
| `/qrset` | `/qr-set`, `/qr-set-on` and `/qr-set-off` |
| `/api horde` | `/api` with any other API, such as `/api openrouter` or `/api koboldcpp` |
| `/imagine-source horde` (also `/sd-source` and `/img-source`) | `/imagine-source` with another source, such as `auto` |
| `/api kobold` | `/api koboldcpp` (or `/api kcpp`) |
| `/api-url api=kobold` (also `/server api=kobold`), which now warns that `kobold` is not a valid API | `/api-url api=koboldcpp`. Give the KoboldCpp URL without `/api`. |
| `/api novel` | `/api` with any other API, such as `/api openrouter` |
| `/imagine-source novel` (also `/sd-source` and `/img-source`) | `/imagine-source` with another source, such as `auto` |
| `/tokenizer nerd` and `/tokenizer nerd2` (NerdStash and NerdStash v2) | `/tokenizer` with another tokenizer, such as `llama3` or `best_match` |
| `/summarize source=extras`, which now warns that the source is invalid when it is given text to summarize | `/summarize source=main` or `/summarize source=webllm` |
| `/expression-classify api=extras` (also `/classify`), which now fails with "Invalid API provided" | `api=local`, `api=llm` or `api=webllm` |
| `/imagine-source extras` (also `/sd-source` and `/img-source`) | `/imagine-source` with another source, such as `auto` |

## Data and settings

- Settings saved by SillyTavern before 1.9, which stored the selected World Info as a single `world_info` value, are no longer upgraded. If your global lorebooks are not selected after switching, select them again.
- AI Horde, NovelAI and KoboldAI Classic are not supported, so saved settings that use them are changed when they load. A notice explains each switch of API.
  - The `koboldhorde` and `novel` main APIs, and settings with no main API, switch to Chat Completion (`main_api: "openai"`) with the OpenRouter source. Add an OpenRouter key, or pick another source.
  - The `kobold` main API (KoboldAI Classic) switches to Text Completion with the KoboldCpp type. The KoboldAI server URL is copied to the KoboldCpp URL, without its trailing `/api`, unless a KoboldCpp URL is already saved.
  - The NerdStash, NerdStash v2 and KoboldAI API tokenizers (saved IDs 4, 5 and 10) switch to Best match (99). Other tokenizer IDs are unchanged.
- New users start on Chat Completion with the OpenRouter source, not AI Horde.
- The `horde_settings` block of `settings.json` is no longer read or saved.
- The Image Generation extension switches the `horde` source to `auto` (Stable Diffusion Web UI) and clears the saved model, sampler, scheduler and VAE. Prompts and styles are kept. It deletes the `horde`, `horde_nsfw` and `horde_sanitize` keys from `extension_settings.sd`. Its default source for new users is now `auto` instead of `extras`.
- The Image Captioning extension switches the `horde` source to `local`.
- The `kai_settings` block of `settings.json` (the KoboldAI Classic URL, selected preset, samplers, sampler order and streaming setting) is no longer read or saved. Only its `api_server` is used, once, to fill in the KoboldCpp URL. The samplers are not copied to Text Completion, so pick a Text Completion preset after the switch.
- Settings saved before `kai_settings` existed, which kept the KoboldAI Classic samplers, `api_server` and `preset_settings` at the top level of `settings.json`, are no longer read either. Only the top-level `api_server` is still used to fill in the KoboldCpp URL.
- KoboldAI Classic presets in `data/<user>/KoboldAI Settings/` are no longer loaded, and the default ones (`Deterministic`, `Neutral`, `RecoveredRuins`, `Universal-Creative`, `Universal-Light` and `Universal-Super-Creative`) are no longer installed. The folder is left on disk, and new users do not get one. Text Completion ships presets with most of the same names.
- The `public/KoboldAI Settings` folder of installs older than SillyTavern 1.12 is no longer moved into the user data folder at startup, because nothing reads those presets any more.
- `power_user.relaxed_api_urls` is deleted from saved settings when they load.
- The `nai_settings` block of `settings.json` (the NovelAI model, selected preset, samplers, preamble, AI module, banned tokens, logit bias and streaming setting) is no longer read or saved. Settings saved before `nai_settings` existed, which kept these at the top level of `settings.json`, and the old top-level `nai_preamble` value, which was moved into `nai_settings.preamble`, are no longer read either.
- NovelAI presets in `data/<user>/NovelAI Settings/` are no longer loaded, and the 24 default ones (such as `Talker-Chat-Clio`, `Carefree-Kayra` and `Erato-Dragonfruit`) are no longer installed. The folder is left on disk, and new users do not get one.
- The `public/NovelAI Settings` folder of installs older than SillyTavern 1.12 is no longer moved into the user data folder at startup, because nothing reads those presets any more.
- The `NovelAI` context template is no longer installed for new users. Copies already in `data/<user>/context/` are kept and still work.
- Saved AI Horde and NovelAI API keys (`api_key_horde` and `api_key_novel` in `secrets.json`) are deleted at startup, and the server logs which keys it deleted.
- The Image Generation extension switches the `novel` source to `auto` (Stable Diffusion Web UI) the same way as the `horde` source, and deletes the `novel_anlas_guard`, `novel_sm`, `novel_sm_dyn`, `novel_decrisper` and `novel_variety_boost` keys from `extension_settings.sd`.
- The TTS extension switches the `Novel` provider to `System` (the browser's own voices) and deletes `extension_settings.tts.Novel`, with its voice map and custom voices.
- The SillyTavern Extras API is not supported, so the built-in extensions change saved settings that use it when they load:
  - Image Captioning switches the `extras` source to `local`. The old `caption.local` flag, from before captioning had sources, now always becomes the `local` source (`false` used to mean Extras), and settings with no source get `local` instead of `extras`.
  - Character Expressions switches the Extras classifier API (`api: 1`, saved as a number or a string) to local.
  - Summarize switches the `extras` source to `main` (the Main API). New users start on `main` instead of `extras`.
  - Image Generation switches the `extras` source to `auto` (Stable Diffusion Web UI) the same way as the `horde` source, and deletes `extension_settings.sd.horde_karras`. New users no longer get `horde_karras` in their settings.
  - Vector Storage switches the `extras` vectorization source to `transformers` (local) and shows a notice, because vectors made by the Extras API cannot be reused: vectorize your chats, files and World Info again. Vectors already stored for the Extras source stay in `data/<user>/vectors/extras/` until you purge them. The `extras` summary source switches to `main`.
  - TTS switches the `Coqui` provider to `System` and deletes `extension_settings.tts.Coqui`, the same way as the `Novel` provider. The Edge provider's `provider: "extras"` switches to `"plugin"` (the Edge TTS server plugin), which is now also the default.
- The Extras API address, API key and auto-connect setting (`apiUrl`, `apiKey` and `autoConnect` in `extension_settings`) are deleted from saved settings when they load, so the Extras API key no longer stays in `settings.json` in plain text. `extension_settings.rvc` and `extension_settings.chromadb` are deleted the same way. New users no longer get these keys, nor twenty Summarize settings that only the Extras API used (such as `memory.shortMemoryLength`, `memory.repetitionPenalty` and `memory.temperature`); copies of those already saved are left alone and unused.
- The Image Captioning and Vector Storage extensions get their own `server_url` once, when settings load: their secondary URL if its checkbox was on, otherwise the Text Completion server URL of their local source (Ollama, llama.cpp, vLLM, KoboldCpp or Text Generation WebUI). Captioning's `ollama_current` and `vllm_current` models switch to `ollama_custom` and `vllm_custom`, with the model that was selected in the Text Completion settings.

## Hosting

- Docker Compose builds the image from this repository as `onitavern:latest` instead of pulling SillyTavern's image, and the service and container are named `onitavern` instead of `sillytavern`. If you are switching from SillyTavern's Compose setup, stop and remove the old container first (`docker rm -f sillytavern`) so the new one can use port 8000, and use `onitavern` in your `docker compose` commands.
- Node.js 24.15 or newer is required; SillyTavern needs Node.js 20. On an older version the server prints an error and exits at startup, so install a newer Node.js. The Docker image already ships a new enough version.
- When the system Git installs or updates extensions and server plugins, it no longer sees environment variables that start with `GIT_` (such as `GIT_SSH_COMMAND`, `GIT_SSL_CAINFO` or `GIT_SSL_NO_VERIFY`), nor `EDITOR`, `VISUAL`, `PAGER` and `SSH_ASKPASS`. Set the matching option in your Git configuration instead, such as `core.sshCommand`, `http.sslCAInfo` or `http.sslVerify` in `~/.gitconfig`. Proxy variables such as `HTTPS_PROXY` still work.
- When `requestProxy` is enabled, outgoing requests no longer read the `npm_config_proxy`, `npm_config_http_proxy`, `npm_config_https_proxy` and `npm_config_no_proxy` variables that npm sets from its own proxy settings when you start the server with `npm start`. They use the `requestProxy` settings in `config.yaml` and the standard `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` variables.
- Bun and Deno are no longer supported, and the `start:bun` and `start:deno` scripts in `package.json` are gone. Run the server on Node.js with `npm start` or `node server.js`.
- The Electron desktop wrapper is gone: the `src/electron/` folder with its `start.sh` and `Start.bat`, the `start:electron` script in `package.json`, and the wrapper's `--width` and `--height` options. Run `npm run start:global` instead, which reads the same configuration and data as the wrapper did, and open the address it prints in a browser. If you ran the wrapper before, you can delete the leftover `src/electron/node_modules/` folder.
