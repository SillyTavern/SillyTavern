# Text-to-Speech (TTS) Extension (`tts`)

## Overview
Built-in SillyTavern extension (`manifest.json` `display_name: "TTS"`, `loading_order: 10`, `hooks.activate: "init"`) [manifest.json:hooks] that orchestrates automated and on-demand message narration across 28 built-in and dynamically registered TTS providers. `index.js` coordinates chat/streaming event listeners, text preprocessing, multi-voice dialogue/action segmentation, dual-stage queuing (`ttsJobQueue` -> `audioJobQueue`), optional RVC voice conversion and VRM lip-sync hooks, and voice-map persistence. Browser-side ONNX Kokoro inference (`kokoro-worker.js`) and streaming PCM playback (`tts-webui.js`) delegate to runtime libraries in `./lib/README.md`.

## Interface

### Core Orchestrator (`index.js`)
- `init()` [index.js:init]: Extension activation hook; renders `settings.html` into `#tts_container`, loads settings and active provider, adds wand audio controls, starts the 1000ms `ModuleWorkerWrapper` interval [index.js:UPDATE_INTERVAL], subscribes to `eventSource` lifecycle events, registers `/speak` (aliases `narrate`, `tts`), and appends `audioElement` (`#tts_audio`) to `document.body`.
- `registerTtsProvider(name, provider)` [index.js:registerTtsProvider]: Registers a new provider class in `ttsProviders` [index.js:ttsProviders], appends an `<option>` to `#tts_provider`, and loads it immediately if `extension_settings.tts.currentProvider === name`.
- `saveTtsProviderSettings()` [index.js:saveTtsProviderSettings]: Persists `ttsProvider.settings` to `extension_settings.tts[ttsProviderName]`, updates `voiceMap`, and invokes `saveSettingsDebounced()`.
- `initVoiceMap(unrestricted = false)` [index.js:initVoiceMap]: Single-flight async voice map builder (`initVoiceMapInternal` [index.js:initVoiceMapInternal]) creating `VoiceMapEntry` [index.js:VoiceMapEntry] UI selects for active characters or all characters.
- `getCharacters(unrestricted)` [index.js:getCharacters]: Resolves character keys (including `DEFAULT_VOICE_MARKER` (`'[Default Voice]'`) [index.js:DEFAULT_VOICE_MARKER] and multi-voice suffixes `("Quotes")`, `(*Text inside asterisks*)`, `(Other text)` when `multi_voice_enabled` is set).
- `getPreviewString(lang)` [index.js:getPreviewString]: Returns a localized sample string from a 34-language map (or Latin fallback) for voice previews.
- `sanitizeId(input)` [index.js:sanitizeId]: Converts a character or voice name into a valid DOM element ID.
- Global helpers bound on `globalThis`: `debugTtsPlayback` [index.js:debugTtsPlayback], `tts_preview` [index.js:tts_preview], and `playFullConversation` [index.js:playFullConversation].

### Built-in Provider Classes (`ttsProviders`) [index.js:ttsProviders]
- **Cloud / Server-Proxied APIs**:
  - `AzureTtsProvider` [azure.js:AzureTtsProvider] (`/api/azure/list`, `/api/azure/generate`, `SECRET_KEYS.AZURE_TTS`)
  - `ChutesTtsProvider` [chutes.js:ChutesTtsProvider] (`/api/openai/chutes/generate-voice`, `SECRET_KEYS.CHUTES`, static Kokoro voice catalog)
  - `ElectronHubTtsProvider` [electronhub.js:ElectronHubTtsProvider] (`/api/openai/electronhub/models`, `/api/openai/electronhub/generate-voice`, `SECRET_KEYS.ELECTRONHUB`, dynamic schema parameters)
  - `ElevenLabsTtsProvider` [elevenlabs.js:ElevenLabsTtsProvider] (`/api/speech/elevenlabs/*`, `SECRET_KEYS.ELEVENLABS`, history deduplication, instant voice cloning)
  - `GoogleNativeTtsProvider` [google-native.js:GoogleNativeTtsProvider] (`/api/google/list-native-voices`, `/api/google/generate-native-tts`, Gemini TTS models)
  - `GoogleTranslateTtsProvider` [google-translate.js:GoogleTranslateTtsProvider] (`/api/google/list-voices`, `/api/google/generate-voice`, 200-char recursive split)
  - `MiniMaxTtsProvider` [minimax.js:MiniMaxTtsProvider] (`/api/minimax/generate-voice`, `SECRET_KEYS.MINIMAX`, custom models/voices, float-to-int pitch migration)
  - `NovelTtsProvider` [novel.js:NovelTtsProvider] (`/api/novelai/generate-voice`, 13 built-in voices + custom voice seeds)
  - `OpenAITtsProvider` [openai.js:OpenAITtsProvider] (`/api/openai/generate-voice`, 9 static voices, `gpt-4o-mini-tts` per-character instructions via `MutationObserver`)
  - `OpenAICompatibleTtsProvider` [openai-compatible.js:OpenAICompatibleTtsProvider] (`/api/openai/custom/generate-voice`, `SECRET_KEYS.CUSTOM_OPENAI_TTS`)
  - `PollinationsTtsProvider` [pollinations.js:PollinationsTtsProvider] (`/api/speech/pollinations/voices`, `/api/speech/pollinations/generate`, 1000-char chunked async generator)
  - `VolcengineTtsProvider` [volcengine.js:VolcengineTtsProvider] (`/api/volcengine/generate-voice`, `SECRET_KEYS.VOLCENGINE_APP_ID`, `SECRET_KEYS.VOLCENGINE_ACCESS_KEY`)
- **Local / Self-Hosted / Extras Servers**:
  - `AllTalkTtsProvider` [alltalk.js:AllTalkTtsProvider] (AllTalk V1/V2 HTTP API, narrator splitting, RVC overrides, streaming URLs, `updateStatus` [alltalk.js:updateStatus])
  - `ChatterboxTtsProvider` [chatterbox.js:ChatterboxTtsProvider] (Chatterbox TTS Server `/api/ui/initial-data`, `/get_predefined_voices`, `/get_reference_files`, `/tts`)
  - `CoquiTtsProvider` [coqui.js:CoquiTtsProvider] (Extras `coqui-tts` module, `coqui_api_models_settings.json` [coqui_api_models_settings.json:id], `coqui_api_models_settings_full.json` [coqui_api_models_settings_full.json:id])
  - `CosyVoiceProvider` [cosyvoice.js:CosyVoiceProvider] (`/speakers`, `/`)
  - `EdgeTtsProvider` [edge.js:EdgeTtsProvider] (`EDGE_TTS_PROVIDER.extras` via Extras `edge-tts` or `EDGE_TTS_PROVIDER.plugin` via `/api/plugins/edge-tts/*`)
  - `GptSoVITSAdapterProvider` [gpt-sovits-adapter.js:GptSoVITSAdapterProvider] (`GPT-SoVITS_sillytavern_adapter` `/speakers`, `/`)
  - `GptSovitsV2Provider` [gpt-sovits-v2.js:GptSovitsV2Provider] (`GPT-SoVITS-V2` `/speakers`, `/`)
  - `GSVITtsProvider` [gsvi.js:GSVITtsProvider] (`/character_list`, GET `/tts?...` URL builder)
  - `SBVits2TtsProvider` [sbvits2.js:SBVits2TtsProvider] (Style-Bert-VITS2 `/models/info`, `/voice`)
  - `SileroTtsProvider` [silerotts.js:SileroTtsProvider] (Silero / Extras `silero-tts` `/session`, `/speakers`, `/generate`)
  - `TtsWebuiProvider` [tts-webui.js:TtsWebuiProvider] (TTS WebUI / Chatterbox `/v1/audio/speech`, streaming WAV via `AudioWorkletNode('pcm-processor')`)
  - `VITSTtsProvider` [vits.js:VITSTtsProvider] (`vits-simple-api` `/voice/speakers`, `/voice/<model_type>`)
  - `XTTSTtsProvider` [xtts.js:XTTSTtsProvider] (XTTSv2 / Extras `xtts-tts` `/speakers`, `/set_tts_settings`, `/tts_to_audio/`, `/tts_stream/`)
- **Browser / Local Runtime Providers**:
  - `KokoroTtsProvider` [kokoro.js:KokoroTtsProvider] (spawns module Worker `kokoro-worker.js` [kokoro-worker.js:initializeTts], [kokoro-worker.js:generateTts] which imports `./lib/kokoro.web.js`)
  - `SpeechT5TtsProvider` [speecht5.js:SpeechT5TtsProvider] (`/api/speech/synthesize` with `Xenova/speecht5_tts` and 2048-byte speaker embeddings)
  - `SystemTtsProvider` [system.js:SystemTtsProvider] (`window.speechSynthesis` with `speechUtteranceChunker` [system.js:speechUtteranceChunker] returning `/sounds/silence.mp3` `Response`)

### UI Templates, Styles, and Data Catalogs
- `manifest.json` [manifest.json:display_name]: Extension metadata (`optional: ["silero-tts", "edge-tts", "coqui-tts"]`).
- `settings.html` [settings.html:tts_settings]: Main settings drawer markup (`#tts_provider`, `#tts_status`, `#tts_voicemap_block`, `#tts_provider_settings`, `#playback_rate`, `#tts_regex_block`).
- `style.css` [style.css:voice_preview]: Shared TTS UI styles (`.voice_preview`, `.tts-button`, `.at-*`), importing `./css/minimax-tts.css` and `./css/openai-tts.css`.
- `coqui_api_models_settings.json` / `coqui_api_models_settings_full.json` [coqui_api_models_settings.json:id], [coqui_api_models_settings_full.json:id]: Static Coqui model catalogs structured as `<language>.<dataset>.<model> -> { id, languages?, speakers? }`.

### Subdirectories
- [./lib/README.md](./lib/README.md): Vendored `kokoro-js` v1.2.0 ESM bundle (`kokoro.web.js`) and `PCMProcessor` `AudioWorkletProcessor` (`pcm-processor.js`) for client-side Kokoro ONNX synthesis and streaming 16-bit PCM playback.

---

## Provider Requirements (Developer Reference)
Because I don't know how, or if you can, and/or maybe I am just too lazy to implement interfaces in JS, here's the requirements of a provider that the extension needs to operate.

### class YourTtsProvider
#### Required
Exported for use in extension `index.js`, and added to `ttsProviders` list in `index.js` [index.js:ttsProviders] (or registered dynamically via `registerTtsProvider(name, provider)` [index.js:registerTtsProvider]):
1. `generateTts(text, voiceId)`
2. `fetchTtsVoiceObjects()`
3. `getVoice(voiceName)`
4. `onRefreshClick()`
5. `checkReady()`
6. `loadSettings(settingsObject)`
7. `settings` field
8. `settingsHtml` field

#### Optional
1. `previewTtsVoice()`
2. `separator` field
3. `processText(text)`
4. `dispose()`

### Requirement Descriptions
#### `generateTts(text, voiceId)`
- Must return a `Response` (with `audioData.type` starting with `'audio/'`, e.g., in `['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/webm']`), a playable URL string, or an `AsyncIterable` yielding those values [index.js:tts], [index.js:addAudioJob].
- Must take `text` to be rendered and the `voiceId` to identify the voice to be used (a third `voiceMapKey` argument is also passed by `tts()` [index.js:tts]).

#### `fetchTtsVoiceObjects()`
- Required. Used by the TTS extension to get a list of voice objects from the provider [index.js:initVoiceMapInternal], [index.js:onTtsVoicesClick].
- Must return a list of voice objects representing the available voices:
  1. `name`: a friendly user-facing name to assign to characters. Shows in dropdown list next to user.
  2. `voice_id`: the provider-specific id of the voice used in `fetchTtsGeneration()` / `generateTts()` call.
  3. `preview_url`: a URL to a local/remote audio file that will be used to sample voices (or `false`/`null` when using `previewTtsVoice()`).
  4. `lang`: OPTIONAL language string.

#### `getVoice(voiceName)`
- Required. Must return a single voice object matching the provided `voiceName` [index.js:processTtsQueue]. The voice object must have at least:
  1. `name`: a friendly user-facing name to assign to characters. Shows in dropdown list next to user.
  2. `voice_id`: the provider-specific id of the voice used in `fetchTtsGeneration()` / `generateTts()` call.
  3. `preview_url`: a URL to a local audio file that will be used to sample voices.
  4. `lang`: OPTIONAL language indicator.

#### `onRefreshClick()`
- Required. Users click this button to reconnect/reinit the selected provider [index.js:onRefreshClick].
- Responds to the user clicking the refresh button, which is intended to re-initialize the Provider into a working state, like retrying connections or checking if everything is loaded.

#### `checkReady()`
- Required. Return without error to let TTS extension know that the provider is ready [index.js:initVoiceMapInternal].
- Throw/return an error to block the main TTS extension from initializing the provider and UI. The error will be put in the TTS extension UI status (`#tts_status`) directly [index.js:initVoiceMapInternal], [index.js:setTtsStatus].

#### `loadSettings(settingsObject)`
- Required. Handle the input settings from the TTS extension on provider load [index.js:loadTtsProvider].
- Put code in here to load your provider settings.

#### `settings` field
- Required, used for storing any provider state that needs to be saved.
- Anything stored in this field is automatically persisted under `extension_settings.tts[providerName]` by the main extension in `saveTtsProviderSettings()` [index.js:saveTtsProviderSettings], as well as loaded when the provider is selected in `loadTtsProvider(provider)` [index.js:loadTtsProvider].
- TTS extension doesn't expect any specific contents (though `voiceMap` is stored under `extension_settings.tts[ttsProviderName].voiceMap` by `updateVoiceMap()` [index.js:updateVoiceMap]).

#### `settingsHtml` field
- Required, injected into `#tts_provider_settings` in the TTS extension UI [index.js:loadTtsProvider]. Besides adding it, not relied on by TTS extension directly.

#### `previewTtsVoice()`
- Optional. Function to handle playing previews of voice samples if no direct `preview_url` is available in `fetchTtsVoiceObjects()` response [index.js:tts_preview].

#### `separator` field
- Optional. Used when narrate quoted text is enabled (`extension_settings.tts.narrate_quoted_only`) [index.js:processTtsQueue], [index.js:joinQuotedBlocks].
- Defines the string of characters used to introduce separation between the groups of extracted quoted text sent to the provider. The extension defaults to `' ... '` when omitted [index.js:processTtsQueue].

#### `processText(text)`
- Optional. A function applied to the input text before passing it to the TTS generator (`parseMessageSegments` and `tts`) [index.js:processTtsQueue]. Can be async.

#### `dispose()`
- Optional. Function to handle cleanup of provider resources (such as `eventSource` listeners or Web Workers) when the provider is switched [index.js:onTtsProviderChange].

---

## Invariants
- **Provider registration uniqueness**: `registerTtsProvider(name, provider)` requires a non-empty string `name`, a function/class `provider`, and no existing entry `ttsProviders[name]`, throwing `Error` otherwise [index.js:registerTtsProvider].
- **Single-flight voice map initialization**: `initVoiceMap()` serializes concurrent runs via `currentInitVoiceMapPromise` and automatically re-runs if `getCurrentChatId()` changed mid-execution [index.js:initVoiceMap]; `onChatChanged()` bounds waiting to `VOICE_MAP_INIT_TIMEOUT` (`3000` ms) via `Promise.race` [index.js:waitForVoiceMapInit], [index.js:onChatChanged].
- **Audio response validation**: Non-string outputs from `generateTts()` must resolve to a `Response` whose `.blob().type` starts with `'audio/'` [index.js:addAudioJob]; `playAudioData()` accepts only `Blob` or URL `string` [index.js:playAudioData].
- **Queue serialization and pause gates**: `processTtsQueue()` runs only when `!currentTtsJob && ttsJobQueue.length > 0 && !audioPaused` [index.js:processTtsQueue]; `processAudioJobQueue()` runs only when `audioJobQueue.length > 0 && audioQueueProcessorReady && !audioPaused` [index.js:processAudioJobQueue].
- **Disabled and empty voice guards**: Characters mapped to `DISABLED_VOICE_MARKER` (`'disabled'`) are skipped (showing a one-time `accountStorage` warning) [index.js:processTtsQueue]; missing voice map entries or `voice.voice_id == null` throw and abort the job [index.js:processTtsQueue].
- **Message deduplication and filtering**: `onMessageEvent()` ignores `message.is_system`, unchanged `hashNew === lastMessageHash`, empty/`'...'` messages, user messages unless `narrate_user` is enabled, and untranslated messages when `narrate_translated_only` is enabled; incremental streaming diffs strip the previously spoken `lastMessage.mes` prefix [index.js:onMessageEvent].
- **Provider settings aliasing**: Most providers (`AzureTtsProvider`, `ChatterboxTtsProvider`, `CoquiTtsProvider`, `CosyVoiceProvider`, `EdgeTtsProvider`, `ElevenLabsTtsProvider`, `GoogleTranslateTtsProvider`, `GptSoVITSAdapterProvider`, `GptSovitsV2Provider`, `NovelTtsProvider`, `OpenAICompatibleTtsProvider`, `OpenAITtsProvider`, `PollinationsTtsProvider`, `SBVits2TtsProvider`, `SileroTtsProvider`, `SpeechT5TtsProvider`, `SystemTtsProvider`, `TtsWebuiProvider`, `VITSTtsProvider`, `XTTSTtsProvider`) assign `this.settings = this.defaultSettings` directly and throw or warn on unrecognized keys in `loadSettings()` [elevenlabs.js:ElevenLabsTtsProvider.loadSettings], [openai.js:OpenAITtsProvider.loadSettings].
- **Secret-key preconditions**: Secret-backed providers (`AzureTtsProvider`, `ChutesTtsProvider`, `ElevenLabsTtsProvider`, `MiniMaxTtsProvider`) require `secret_state[SECRET_KEYS.*]` to be populated before synthesis, and `ElevenLabsTtsProvider`, `ElectronHubTtsProvider`, `ChutesTtsProvider`, `MiniMaxTtsProvider`, `OpenAICompatibleTtsProvider`, and `VolcengineTtsProvider` filter `eventSource` secret callbacks strictly to their own `SECRET_KEYS` [azure.js:AzureTtsProvider.fetchTtsGeneration], [minimax.js:MiniMaxTtsProvider.checkReady], [volcengine.js:VolcengineTtsProvider.constructor].
- **Worker and AudioWorklet preconditions**: `KokoroTtsProvider` requires `kokoro-worker.js` initialization (`600000` ms timeout) and splits text at `400` chars via `splitRecursive` [kokoro.js:KokoroTtsProvider.initializeWorker], [kokoro.js:KokoroTtsProvider.generateTts]; `TtsWebuiProvider` strips the 44-byte WAV header on the first streamed chunk and clamps `currentVolume` to `[0, 2.0]` [tts-webui.js:TtsWebuiProvider.processStreamingAudio], [tts-webui.js:TtsWebuiProvider.setVolume]; `SpeechT5TtsProvider` rejects speaker embedding files whose size is not exactly `2048` bytes [speecht5.js:SpeechT5TtsProvider.loadSettings].

## Side Effects
- **Network calls**:
  - SillyTavern backend proxy `fetch` routes: `/api/azure/*` [azure.js:AzureTtsProvider], `/api/openai/chutes/generate-voice` [chutes.js:ChutesTtsProvider], `/api/openai/electronhub/*` [electronhub.js:ElectronHubTtsProvider], `/api/speech/elevenlabs/*` [elevenlabs.js:ElevenLabsTtsProvider], `/api/google/*` [google-native.js:GoogleNativeTtsProvider], [google-translate.js:GoogleTranslateTtsProvider], `/api/minimax/generate-voice` [minimax.js:MiniMaxTtsProvider], `/api/novelai/generate-voice` [novel.js:NovelTtsProvider], `/api/openai/generate-voice` [openai.js:OpenAITtsProvider], `/api/openai/custom/generate-voice` [openai-compatible.js:OpenAICompatibleTtsProvider], `/api/speech/pollinations/*` [pollinations.js:PollinationsTtsProvider], `/api/plugins/edge-tts/*` [edge.js:EdgeTtsProvider], `/api/speech/synthesize` [speecht5.js:SpeechT5TtsProvider], `/api/volcengine/generate-voice` [volcengine.js:VolcengineTtsProvider].
  - Local/Extras `doExtrasFetch` and direct `fetch` calls to configurable `provider_endpoint` servers (`AllTalk`, `Chatterbox`, `Coqui`, `CosyVoice`, `Edge` extras, `GSVI`, `GPT-SoVITS-Adapter`, `GPT-SoVITS-V2`, `SBVits2`, `Silero`, `TTS WebUI`, `VITS`, `XTTSv2`), plus static JSON fetches for `coqui_api_models_settings.json` and `coqui_api_models_settings_full.json` [coqui.js:CoquiTtsProvider.loadSettings] and `/sounds/silence.mp3` [index.js:onNarrateOneMessage], [system.js:SystemTtsProvider.generateTts].
- **Web Workers, AudioContext, and Web Speech API**:
  - `KokoroTtsProvider` spawns a module `Worker` (`./kokoro-worker.js`) which dynamically imports `./lib/kokoro.web.js` and downloads/runs ONNX models in-browser [kokoro.js:KokoroTtsProvider.initializeWorker], [kokoro-worker.js:initializeTts].
  - `TtsWebuiProvider` creates an `AudioContext`, loads `./scripts/extensions/tts/lib/pcm-processor.js` via `audioWorklet.addModule`, and streams PCM buffers over `AudioWorkletNode.port` [tts-webui.js:TtsWebuiProvider.initAudioWorklet].
  - `SystemTtsProvider` drives `window.speechSynthesis.speak()` / `.cancel()` / `.getVoices()` and attaches a mobile unlock `click` listener on `document` [system.js:SystemTtsProvider.loadSettings].
- **Global DOM, Audio, and Event Mutations**:
  - `index.js` appends `#tts_audio` to `document.body`, injects controls into `#tts_container` and `#tts_wand_container`, binds delegated `$(document).on('click', '.mes_narrate', ...)`, registers `/speak`, and emits `TTS_JOB_STARTED`, `TTS_AUDIO_READY`, and `TTS_JOB_COMPLETE` on `eventSource` [index.js:tts], [index.js:init].
  - `index.js` invokes optional global integrations `globalThis.rvcVoiceConversion` [index.js:tts] and `globalThis.vrmLipSync` [index.js:playAudioData].
  - `OpenAITtsProvider` attaches a `MutationObserver` on `#tts_voicemap_block` [openai.js:OpenAITtsProvider.setupVoiceMapObserver]; secret-backed providers subscribe to `SECRET_WRITTEN`, `SECRET_DELETED`, and `SECRET_ROTATED` on `eventSource`.
  - Voice preview methods across providers create `<audio>` elements and `URL.createObjectURL(...)` blob URLs.
- **Settings, Secrets, Storage, and Timers**:
  - Mutates `extension_settings.tts` and invokes `saveSettingsDebounced()` [index.js:saveTtsProviderSettings]; reads/writes `accountStorage` keys `tts_disabled_warned_<char>` [index.js:processTtsQueue]; `ElevenLabsTtsProvider` migrates legacy `apiKey` to `writeSecret(SECRET_KEYS.ELEVENLABS, ...)` [elevenlabs.js:ElevenLabsTtsProvider.loadSettings].
  - Runs `setInterval` loops in `index.js` (`UPDATE_INTERVAL` 1000ms worker and streaming ticks) [index.js:init], `silerotts.js` (2000ms module poll) [silerotts.js:SileroTtsProvider.loadSettings], and `xtts.js` (2000ms module poll) [xtts.js:XTTSTtsProvider.loadSettings], plus `setTimeout` / `debounce` timers in `alltalk.js`, `kokoro.js`, `system.js`, and `index.js`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
