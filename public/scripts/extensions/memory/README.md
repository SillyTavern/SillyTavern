# Summarize (Memory) Extension

## Overview
Built-in SillyTavern extension (`[manifest.json:display_name]` `"Summarize"`, `[index.js:MODULE_NAME]` `'1_memory'`, `[manifest.json:loading_order]` `9`) that summarizes chat history automatically or on demand via Main API, Extras API (deprecated), or WebLLM, stores summaries on chat message metadata (`mes.extra.memory`), injects formatted summaries into generation prompts via `setExtensionPrompt`, and exposes the `{{summary}}` macro and `/summarize` slash command.

## Interface
- `[manifest.json:hooks]`: Activation hook `{ "activate": "init" }` (`[manifest.json:optional]` `["summarize"]`, `[manifest.json:js]` `"index.js"`, `[manifest.json:css]` `"style.css"`).
- Exported symbols in `index.js`:
  - `[index.js:MODULE_NAME]`: `'1_memory'`.
  - `[index.js:init]`: Exported async entrypoint; renders `[settings.html:#memory_settings]` into `#summarize_container`, loads settings (`[index.js:loadSettings]`), binds UI listeners (`[index.js:setupListeners]`), subscribes to `eventSource` (`CHAT_CHANGED`, `CHARACTER_MESSAGE_RENDERED`, `MESSAGE_DELETED`, `MESSAGE_UPDATED`, `MESSAGE_SWIPED`), and registers `/summarize` and the `summary` macro.
- Slash command `/summarize` (`[index.js:summarizeCallback]`): Named args `source` (`extras` | `main` | `webllm`), `prompt`, `quiet` (boolean), and optional unnamed text (defaults to `[index.js:forceSummarizeChat]` when empty); returns summary string.
- Macro `summary` (`{{summary}}` in `[index.js:init]`): Registered via `macros.register` (`MacroCategory.CHAT`) when `power_user.experimental_macro_engine` is enabled, else `MacrosParser.registerMacro`; reads `#memory_contents` with fallback to `[index.js:getLatestMemoryFromChat]`.
- Settings keys (`extension_settings.memory.*` via `[index.js:defaultSettings]`): `memoryFrozen`, `SkipWIAN`, `source`, `prompt`, `template`, `position`, `role`, `scan`, `depth`, `promptWords`, `promptInterval`, `promptForceWords`, `overrideResponseLength`, `maxMessagesPerRequest`, and `prompt_builder` (`[index.js:prompt_builders]`: `DEFAULT: 0`, `RAW_BLOCKING: 1`, `RAW_NON_BLOCKING: 2`).
- UI templates and styles: `[settings.html]` (`#memory_settings`, `#summaryExtensionPopoutButton`, `#summary_source`, `#memory_contents`, `#memory_restore`, `#memory_force_summarize`, `#summarySettingsBlock`, `#memory_prompt`, `#memory_template`, `#memory_depth`, `#memory_role`) and `[style.css]`.

## Invariants
- `[index.js:getLatestMemoryFromChat]`, `[index.js:getIndexOfLatestChatSummary]`, `[index.js:onMemoryRestoreClick]`, `[index.js:getRawSummaryPrompt]`, and `[index.js:summarizeChatExtras]` exclude the final chat message when scanning for prior summaries; `[index.js:setMemoryContext]` defaults summary storage index to `Math.max(0, context.chat.length - 2)`.
- `[index.js:onChatEvent]` aborts if `extras` lacks `'summarize'` or `webllm` is unsupported, while streaming is unfinished, while `inApiCall` or `memoryFrozen` is true, when `chat.length === 0`, or when `(lastMessageId, lastMessageHash)` is unchanged; deletes `lastMessage.extra.memory` on message edit/regeneration and restores prior context on deletion.
- `[index.js:getSummaryPromptForNow]` waits up to `1000`ms for `is_group_generating === false` and up to `30000`ms for `is_send_press === false`, and triggers only when `force` is true or message/word thresholds (`promptInterval`, `promptForceWords`) since the last summary are met.
- `[index.js:isContextChanged]` checks `groupId`, `chatId`, and `characterId` before committing summaries in `[index.js:summarizeChatWebLLM]`, `[index.js:summarizeChatMain]`, and `[index.js:summarizeChatExtras]`, discarding stale results.
- `[index.js:forceSummarizeChat]` disallows `summary_sources.extras`; `[index.js:getRawSummaryPrompt]` skips system/empty messages, caps accumulated tokens via `countSourceTokens(getMemoryString(true), 64) <= PROMPT_SIZE`, and respects `maxMessagesPerRequest`.
- `[index.js:getSourceContextSize]` checks `extension_settings.source === summary_sources.extras` (legacy path) vs `extension_settings.memory.source` for `webllm`.

## Side Effects
- **Summarization API calls**: Calls `generateQuietPrompt` or `generateRaw` + `removeReasoningFromString` (`[index.js:summarizeChatMain]`, `[index.js:summarizeCallback]`), `generateWebLlmChatPrompt` (`[index.js:summarizeChatWebLLM]`, `[index.js:summarizeCallback]`), or `doExtrasFetch` `POST ${getApiUrl()}/api/summarize` (`[index.js:callExtrasSummarizeAPI]`).
- **Prompt & chat mutations**: `[index.js:setMemoryContext]` calls `setExtensionPrompt(MODULE_NAME, ...)` (formatting via `substituteParamsExtended`), writes `mes.extra.memory`, and triggers `getContext().saveChat()`. `[index.js:onChatEvent]` and `[index.js:onMemoryRestoreClick]` delete `mes.extra.memory`.
- **Settings & state**: Mutates `extension_settings.memory` with `saveSettingsDebounced()` and module state `lastMessageHash`, `lastMessageId`, and `inApiCall`.
- **DOM & UI**: Renders `#memory_settings`, supports popout window creation inside `#movingDivs` (`[index.js:doPopout]` using `#zoomed_avatar_template`, `dragElement`, `loadMovingUIState`), locks/unlocks send buttons (`deactivateSendButtons` / `activateSendButtons`) during `RAW_BLOCKING`, toggles `[data-summary-source]` controls (`[index.js:switchSourceControls]`), logs `console.table` in auto-config handlers, and displays `toastr` alerts.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
