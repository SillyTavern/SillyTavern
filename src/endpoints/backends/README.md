# backends

## Overview
Express backend routers and helper modules for chat completion, text completion, KoboldAI/KoboldCpp, and Google AI model discovery endpoints.

## Interface
- `[chat-completions.js:router]`: Exported Express Router exposing `POST /status`, `POST /bias`, `POST /generate`, `POST /process`, and mounted `[chat-completions.js:multimodalModels]` sub-router at `/multimodal-models` (`POST /pollinations`, `/aimlapi`, `/nanogpt`, `/electronhub`, `/chutes`, `/mistral`, `/xai`, `/moonshot`, `/workers_ai`).
- `[google-models.js:GoogleModelsHttpError]` / `[google-models.js:GoogleModelsResponseError]`: Exported `Error` subclasses for non-OK HTTP responses and malformed/paginated response errors.
- `[google-models.js:fetchGoogleModels]`: Exported `async function fetchGoogleModels(modelsUrl, fetchImpl = fetch)` returning `Promise<object[]>` of `generateContent`-capable models with stripped `id`.
- `[kobold.js:router]`: Exported Express Router exposing `POST /generate`, `POST /status`, `POST /transcribe-audio`, and `POST /embed`.
- `[text-completions.js:router]`: Exported Express Router exposing `POST /status`, `POST /props`, `POST /generate`, and mounted sub-routers `/ollama` (`POST /download`, `POST /caption-image`), `/llamacpp` (`POST /props`, `POST /slots`), and `/tabby` (`POST /download`).

## Invariants
- `[chat-completions.js:cacheTTL]` / `[chat-completions.js:cachingAtDepth]`: `cacheTTL` resolves to `'1h'` when `claude.extendedTTL` is true else `'5m'`; `cachingAtDepth` is clamped to a non-negative integer or `-1`.
- `[chat-completions.js:router.post('/status')]` / `[chat-completions.js:router.post('/generate')]`: Reject missing `request.body`, unsupported `chat_completion_source`, `COMETAPI` (temporarily disabled), `CustomAuthError` (HTTP 400 `{ error: { message, code } }`), missing `workers_ai_account_id` (`WORKERS_AI`), missing Azure fields (`AZURE_OPENAI`), or missing provider `SECRET_KEYS` without `reverse_proxy` (non-`CUSTOM`); `router.post('/generate')` flattens `json_schema.value` via `flattenSchema`, routes `TEXT_COMPLETION_MODELS` or string `messages` to `/completions` except `OPENROUTER`, and redacts managed `CUSTOM` keys via `redactCustomKey`.
- `[chat-completions.js:sendClaudeRequest]`: Filters tools to `tool.type === 'function'` via `flattenSchema`; strips conflicting sampling params on limited/no-sampling models; adjusts `max_tokens` and sampling params in thinking modes; rewrites trailing `'assistant'` role to `'user'` when `fixThinkingPrefill` or `noPrefillModel` applies.
- `[chat-completions.js:sendMakerSuiteRequest]`: Vertex AI requires `getVertexAIAuth(request)` and valid `SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT` for `'full'` auth; strips sampling params on `noSamplingModel`; disables system prompt and function tools when image modality or `isGemma3` is active; forces `thinkingConfig.includeThoughts = false` on Vertex AI when `thinkingBudget === 0`.
- `[chat-completions.js:sendElectronHubRequest]` / `[chat-completions.js:sendChutesRequest]` / `[chat-completions.js:sendMinimaxRequest]` / `[chat-completions.js:sendAzureOpenAIRequest]`: Provider-specific key checks (HTTP 400 on missing secret); MiniMax merges consecutive same-role messages via `PROMPT_PROCESSING_TYPE.MERGE_TOOLS` and caps `max_tokens` at `2048` for `'M2-her'`; Azure copies only `AZURE_OPENAI_KEYS` and authenticates via `api-key` header.
- `[chat-completions.js:router.post('/bias')]`: Rejects non-array `request.body` (HTTP 400); returns `{}` for `'claude'` or failed tokenizer init; treats bracketed JSON number arrays as raw token IDs.
- `[chat-completions.js:router.post('/process')]`: Rejects non-array `request.body.messages` and unknown `request.body.type` outside `PROMPT_PROCESSING_TYPE` (HTTP 400).
- `[chat-completions.js:multimodalModels]`: Authenticated routes return `[]` when the provider secret (or `workers_ai_account_id`) is missing or upstream `!response.ok`; `/xai` always includes `'grok-4-0709'` on success.
- `[google-models.js:fetchGoogleModels]`: Enforces `pageSize=1000`, rejects non-array `data.models`, non-string or repeated `nextPageToken`, or missing string `model.name`, filters by `supportedGenerationMethods.includes('generateContent')`, and strips `'models/'` prefix for `id`.
- `[kobold.js:router]`: Rewrites `'localhost'` to `'127.0.0.1'` in `api_server`; `/generate` forces story/memory/authors_note/world_info flags to `false` and retries up to `MAX_RETRIES` (`50`) with `2500ms` delay on 403/503; `/transcribe-audio` requires `server` and `request.file`; `/embed` sorts embeddings by `a.index - b.index`.
- `[text-completions.js:router]`: Rewrites `'localhost'` to `'127.0.0.1'` and strips trailing `/v1` via `trimV1`; `/generate` whitelists body keys per `api_type` (`stop` sliced to 4 for `OPENAI_KEYS`, `raw: true` for `OLLAMA`); `/llamacpp/slots` validates `action` (`erase|info|restore|save`), numeric `id_slot`, and `filename`; `/tabby/download` requires `permission === 'admin'` (HTTP 403 otherwise).

## Side Effects
- `[chat-completions.js]` / `[kobold.js]` / `[text-completions.js]` / `[google-models.js]`: Read config via `getConfigValue`, secrets via `readSecret`, and cookie secrets via `getCookieSecret`; mutate `request.body` and `request.socket` `'close'` listeners to trigger `AbortController` and upstream abort calls (`abortKoboldCppRequest`, Kobold `/extra/abort`); execute outbound HTTP requests (`fetch`, `fetchGoogleModels`) and stream responses via `forwardFetchResponse` or `parseOllamaStream`; log via `console`.
- `[chat-completions.js:isOpenRouterModelCacheable]`: Mutates module-scoped `openRouterCacheableModels` from `openrouter.ai/api/v1/models`.
- `[kobold.js:router.post('/transcribe-audio')]`: Reads `request.file.path` via `fs.readFileSync` and deletes it via `fs.unlinkSync`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
