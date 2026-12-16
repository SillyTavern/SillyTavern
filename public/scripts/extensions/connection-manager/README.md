# Connection Manager Extension

## Overview
Built-in SillyTavern extension (`[manifest.json:display_name]` `"Connection Profiles"`, `[index.js:MODULE_NAME]` `'connection-manager'`, `[manifest.json:loading_order]` `1`) that captures, persists, edits, inspects, reloads, switches, and deletes named `ConnectionProfile` presets across Chat Completion (`'cc'`) and Text Completion (`'tc'`) modes, with transactional custom-connection snapshots and streaming generation via `ConnectionManagerRequestService` (imported from `../shared.js`).

## Interface
- `[manifest.json:hooks]`: Activation hook `{ "activate": "init" }` (`[manifest.json:js]` `"index.js"`, `[manifest.json:css]` `"style.css"`).
- `[index.js:init]`: Exported async entrypoint; renders `[settings.html]` into `#rm_api_block`, initializes `extension_settings.connectionManager`, binds profile CRUD/UI handlers, and registers slash commands.
- Slash commands registered in `[index.js:init]`:
  - `/profile` (`await`, `timeout`): gets active profile name or switches to `'<None>'` / fuzzy-matched profile via `[index.js:findProfileByName]`.
  - `/profile-list`: returns JSON array of profile names.
  - `/profile-create`: creates and selects a profile from active settings (`name`).
  - `/profile-update`: updates the currently selected profile from active settings.
  - `/profile-get`: returns JSON-serialized active or named profile.
  - `/profile-genstream` (callback `[index.js:generateStreamCallback]`): generates text through `[index.js:ConnectionManagerRequestService]` (`sendRequest` / `getProfileIcon`) with `lock`, `profile`, `reasoning`, `system`, `length`, `generating`, `completed`, `delay`, `stop`, `onStop`, and `onComplete` arguments.
- Events emitted on `eventSource`: `CONNECTION_PROFILE_CREATED`, `CONNECTION_PROFILE_UPDATED`, `CONNECTION_PROFILE_DELETED`, `CONNECTION_PROFILE_LOADED`, `MAIN_API_CHANGED`, and `CHATCOMPLETION_SOURCE_CHANGED` (`[index.js:init]`, `[index.js:deleteConnectionProfile]`, `[index.js:applyConnectionProfile]`).
- Settings keys (`extension_settings.connectionManager`): `profiles` (`ConnectionProfile[]`) and `selectedProfile` (`string | null`) (`[index.js:DEFAULT_SETTINGS]`).
- UI templates and styles: `[settings.html]` (`#connection_profiles`, `#connection_profile_spinner`, `#view_connection_profile`, `#create_connection_profile`, `#update_connection_profile`, `#edit_connection_profile`, `#reload_connection_profile`, `#delete_connection_profile`, `#connection_profile_details_content`), `[profile.html]`, `[edit.html]`, `[view.html]`, and `[style.css]`.

## Invariants
- `[index.js:CC_COMMANDS]` intentionally executes `'api'` twice (`['api', 'preset', 'api', ...]`) because applying a preset can overwrite the selected API; `[index.js:TC_COMMANDS]` governs Text Completion commands and `[index.js:CUSTOM_CONNECTION_COMMANDS]` (`['api', 'api-url', 'model', 'prompt-post-processing', 'secret-id']`) governs custom connection fields.
- `[index.js:ALLOW_EMPTY]` (`['stop-strings', 'start-reply-with']`) defines the only keys permitted to persist `''` and applied with `force: 'true'` (`[index.js:readProfileFromCommands]`, `[index.js:applyConnectionProfile]`).
- `[index.js:readProfileFromCommands]` derives mode (`'cc'` when `main_api === 'openai'`, else `'tc'`), strips opposing-mode keys and disabled `<key>-state === 'false'` fields when `cleanUp` is true, and persists excluded custom connections as `{ version: 1, excluded: true }`.
- `[index.js:createConnectionProfile]` and the edit handler in `[index.js:init]` sanitize profile names with `DOMPurify.sanitize` and reject empty names, duplicates, and `'<None>'` (`NONE`).
- `[index.js:applyConnectionProfile]` validates `profile.api` against `getContext().CONNECT_API_MAP`, wraps custom-connection changes with `beginCustomConnectionTransition()` / `release()`, skips `CUSTOM_CONNECTION_COMMANDS` when snapshot/legacy custom data is present, and rolls back via `restorePrevious()` + `resultCheckStatus()` on error.
- `selectProfile` in `[index.js:init]` serializes profile switches through `selectionQueue` and `selectionRevision`, aborting superseded transitions before committing.
- `[index.js:generateStreamCallback]` aborts when `'connection-manager'` is in `disabledExtensions`, when no effective profile ID exists, or when `abortController?.signal?.aborted` is set.

## Side Effects
- **Settings persistence**: Mutates `extension_settings.connectionManager.profiles` and `selectedProfile` and invokes `saveSettingsDebounced()` on select, create, update, edit, and delete (`[index.js:init]`).
- **Global & provider state mutations**: Executes `SlashCommandParser.commands[command].callback` with `quiet: 'true'`, mutates `oai_settings`, invokes `restoreCustomConnection`, `refreshCustomConnection`, `commitCustomConnection`, `cancelStatusCheck`, `resultCheckStatus`, and calls `connectChatCompletion()` (`[index.js:applyConnectionProfile]`, `[index.js:init]`).
- **Network / generation**: Calls `ConnectionManagerRequestService.sendRequest(...)` for streaming or non-streaming completions in `[index.js:generateStreamCallback]` and `connectChatCompletion()` during qualification in `[index.js:init]`.
- **DOM & UI**: Updates `#connection_profiles`, `#connection_profile_details_content`, button `.disabled` states, `[index.js:ConnectionManagerSpinner]` (`#connection_profile_spinner`), `settingsToUpdate` form controls during rollback, `Popup.show.confirm` / `callGenericPopup`, `StreamingDisplay`, `deactivateSendButtons()` / `activateSendButtons()`, and `toastr` notifications.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
