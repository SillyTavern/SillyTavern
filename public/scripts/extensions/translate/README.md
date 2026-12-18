# Chat Translation Extension

## Overview
SillyTavern extension (`Chat Translation`, `loading_order: 1`) that translates incoming character messages, reasoning blocks, outgoing user messages, impersonation output, and full chats across 8 backend translation providers (`libre`, `google`, `lingva`, `deepl`, `deeplx`, `oneringtranslator`, `bing`, `yandex`). Activated via `[manifest.json:hooks]` (`activate: "init"`).

## Interface
- `[index.js:translate]` - Exported async translation function (also exposed on `[index.js:globalThis.translate]`) taking `(text, lang, provider)` and returning translated text.
- `[index.js:autoModeOptions]` - Exported enum `{ NONE: 'none', RESPONSES: 'responses', INPUT: 'inputs', BOTH: 'both' }`.
- `[index.js:init]` - Exported async activation hook that loads templates (`[index.html]`, `[buttons.html]`), restores settings, binds UI/secret/chat listeners, and registers the `/translate` slash command.
- Provider dispatchers in `[index.js:translateInner]`: `[index.js:translateProviderOneRing]`, `[index.js:translateProviderLibre]`, `[index.js:translateProviderGoogle]`, `[index.js:translateProviderLingva]`, `[index.js:translateProviderDeepl]`, `[index.js:translateProviderDeepLX]`, `[index.js:translateProviderBing]`, `[index.js:translateProviderYandex]`, plus `[index.js:chunkedTranslate]`.
- Event and UI handlers: `[index.js:handleIncomingMessage]`, `[index.js:handleOutgoingMessage]`, `[index.js:handleImpersonateReady]`, `[index.js:handleMessageEdit]`, `[index.js:handleMessageReasoningEdit]`, `[index.js:handleMessageReasoningDelete]`, `[index.js:onMessageTranslateClick]`, `[index.js:onTranslateChatClick]`, `[index.js:onTranslateInputMessageClick]`, `[index.js:onTranslationsClearClick]`.
- Slash command `/translate` (registered in `[index.js:init]`) - Named args `target` and `provider`, unnamed required text argument, returns translated string.
- UI templates: `[index.html]` (settings panel), `[buttons.html]` (wand menu buttons), `[deleteConfirmation.html]` (clear-translations confirmation modal), `[style.css]`.

## Invariants
- `[index.js:loadSettings]`: Backfills missing keys on `extension_settings.translate` from `[index.js:defaultSettings]` (`target_language: 'en'`, `internal_language: 'en'`, `provider: 'google'`, `auto_mode: 'none'`, `deepl_endpoint: 'free'`).
- `[index.js:translate]`: Short-circuits `''` to `''`, defaults omitted `lang`/`provider` from `extension_settings.translate`, and preserves markdown image links (`/!\[.*?]\([^)]*\)/`) verbatim around translated segments.
- `[index.js:chunkedTranslate]`, `[index.js:translateInner]`: Enforces provider chunk limits via `splitRecursive` (`google`: 5000, `lingva`: 5000, `yandex`: 5000, `deeplx`: 1500, `bing`: 1000; `libre`, `deepl`, `oneringtranslator` are unchunked).
- `[index.js:translateProviderDeepl]`: Requires `secret_state.deepl` (throws `Error('No DeepL API key')` when missing) and defaults endpoint to `'free'`.
- `[index.js:translateInner]`: Falls back to returning raw `text` and logging `console.error` for unrecognized providers.
- `[index.js:translate]` error handling: Catches provider/HTTP errors (`!response.ok`), logs via `console.log`, notifies via `toastr.error`, and returns `undefined`.
- `[index.js:translateIncomingMessage]`, `[index.js:translateIncomingMessageReasoning]`: Skip missing messages and active swipe placeholders (`[index.js:isGeneratingSwipe]`, `.mes_text === '...'`), and initialize non-object `message.extra` to `{}`.
- `[index.js:onTranslateChatClick]`: Serializes whole-chat translation with `[index.js:translateChatExecuting]` to prevent concurrent runs.
- `[index.js:onTranslationsClearClick]`: Requires `POPUP_TYPE.CONFIRM` before clearing `display_text` and `reasoning_display_text`.
- `[index.js:init]` (`/translate` slash command): Applies `args.target` only if present in `Object.values(languageCodes)`.

## Side Effects
- Network calls: `POST` with `getRequestHeaders()` to `/api/translate/{onering,libre,google,lingva,deepl,deeplx,bing,yandex}` and template fetches via `renderExtensionTemplateAsync`.
- Settings & chat state mutations: Updates `extension_settings.translate` (`saveSettingsDebounced()`), mutates `context.chat[messageId].mes` (for outgoing translation) and `.extra.display_text` / `.extra.reasoning_display_text`, and persists via `context.saveChat()`.
- DOM mutations: Injects templates into `#translate_wand_container` and `#translation_container`, populates `#translation_target_language` from `[index.js:languageCodes]`, adds `translate` class to `document.body`, updates `#send_textarea` (dispatching `input`), and refreshes messages/reasoning via `updateMessageBlock` and `updateReasoningUI`.
- EventBus subscriptions (`eventSource`): Listens to `SECRET_WRITTEN`, `SECRET_DELETED`, `SECRET_ROTATED`, `MESSAGE_SWIPED`, `IMPERSONATE_READY`, `MESSAGE_UPDATED`, `MESSAGE_REASONING_EDITED`, `MESSAGE_REASONING_DELETED`, and registers `makeFirst` handlers on `CHARACTER_MESSAGE_RENDERED` and `USER_MESSAGE_RENDERED`.
- Global & command registrations: Sets `globalThis.translate` and registers `/translate` in `SlashCommandParser`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
