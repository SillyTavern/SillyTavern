# Quick Replies Extension

## Overview
SillyTavern extension (`Quick Replies`, `loading_order: 12`, version `2.0.0`) providing reusable prompt/STscript buttons, context-menu hierarchies, auto-execution triggers, and slash commands across global, per-chat, and per-character scopes. Coordinates v1-to-v2 set/settings migration, startup readiness queueing, `eventSource` lifecycle hooks, `QuickReplyApi`, and `ButtonUi`/`SettingsUi`. Activated via `[manifest.json:hooks]` (`activate: "init"`).

## Interface
- Extension entrypoint & globals (`index.js`):
  - `[index.js:init]` - Activation hook that loads sets (`[index.js:loadSets]`) and settings (`[index.js:loadSettings]`), mounts `SettingsUi` and `ButtonUi`, constructs `[index.js:quickReplyApi]` (`QuickReplyApi`), initializes `SlashCommandHandler` and `AutoExecuteHandler`, and registers `APP_READY` (`[index.js:finalizeInit]`).
  - Logging & utilities: `[index.js:debug]`, `[index.js:log]`, `[index.js:warn]` (gated by `[index.js:_VERBOSE]`), `[index.js:debounceAsync]` (re-exported from `../../utils.js`).
  - Globals assigned in `[index.js:init]`: `globalThis.quickReplyApi` and `globalThis.executeQuickReplyByName` (`[index.js:executeQuickReplyByName]`).
- Templates & styles: `[html/settings.html]`, `[html/qrEditor.html]`, `[style.css]`, `[style.less]`.
- Subdirectories:
  - `./api/README.md` - Imperative `QuickReplyApi` wrapper for executing, listing, toggling, and managing sets, Quick Replies, and context links.
  - `./src/README.md` - Core models (`QuickReply`, `QuickReplySet`, `QuickReplyConfig`, `QuickReplySetLink`, `QuickReplyContextLink`, `QuickReplySettings`), `AutoExecuteHandler`, `SlashCommandHandler`, and UI components (`./src/ui/README.md`, `./src/ui/ctx/README.md`).

## Invariants
- `[index.js:executeIfReadyElseQueue]`, `[index.js:finalizeInit]`: Lifecycle events received before `isReady === true` are queued FIFO in `[index.js:executeQueue]` and drained after `autoExec.handleStartup()` completes on `APP_READY`.
- `[index.js:loadSets]`: Populates `QuickReplySet.list` in two passes (migrating v1 sets to `version = 2` and hydrating `QuickReplySet` instances first, then mapping `qrList` via `QuickReply.from` and calling `init()`) so cross-set context links resolve reliably.
- `[index.js:loadSettings]`: Migrates v1 `extension_settings.quickReply` to `extension_settings.quickReplyV2` and falls back to `[index.js:defaultSettings]` on deserialization error.
- `[index.js:handleCharChange]`, `[index.js:onChatChanged]`, `[index.js:purgeCharacterQuickReplySets]`, `[index.js:updateCharacterQuickReplySets]`: Detach `settings.charConfig` in group chats (`selected_group`) or when `this_chid` is unset; load `settings.chatConfig` from `chat_metadata.quickReply` only when a chat is active; clean up or migrate `settings.characterConfigs` entries on character delete/rename.
- `[index.js:onAiMessage]`, `[index.js:onBeforeGeneration]`: Suppress AI auto-execute on swipe placeholders (`mes === '...'`) and skip pre-generation auto-execute on dry runs (`isDryRun`) or group chats lacking an active `this_chid`.
- `[index.js:executeQuickReplyByName]`: Resolves by label across active configs (`config`, `chatConfig`, `charConfig`) first, then falls back to `setName.qrLabel` lookup via `QuickReplySet.get`, throwing `Error` if no matching executable Quick Reply exists.

## Side Effects
- Network calls: `[index.js:loadSets]` sends `POST /api/settings/get` (`getRequestHeaders()`).
- DOM & UI mutations: Mounts `SettingsUi` into `#qr_container` (`[index.js:init]`), shows/refreshes `ButtonUi`, and rerenders `SettingsUi` on chat changes (`[index.js:onChatChanged]`).
- Settings & state mutations: Populates `QuickReplySet.list`, migrates/writes `extension_settings.quickReplyV2` and `settings.characterConfigs` (`settings.save()`), and exposes `globalThis.quickReplyApi` and `globalThis.executeQuickReplyByName`.
- EventBus subscriptions (`eventSource`): Listens to `APP_READY`, `CHAT_CHANGED`, `CHARACTER_DELETED`, `CHARACTER_RENAMED`, `GROUP_MEMBER_DRAFTED`, `WORLD_INFO_ACTIVATED`, `CHAT_CREATED`, `GROUP_CHAT_CREATED`, `GENERATION_AFTER_COMMANDS`, and registers `makeFirst` handlers for `USER_MESSAGE_RENDERED` and `CHARACTER_MESSAGE_RENDERED`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
