# Regex Extension

## Overview
SillyTavern extension (`Regex`, `loading_order: 1`) that compiles, caches, manages, debugs, and executes regular-expression text-transformation scripts across three scopes (`GLOBAL`, `SCOPED` per character, and `PRESET` per API preset). Separates pure regex execution and storage access (`engine.js`) from the UI editor, interactive debugger, preset manager, bulk operations, and slash commands (`index.js`). Activated via `[manifest.json:hooks]` (`activate: "init"`).

## Interface
- Execution & storage engine (`engine.js`):
  - Enums & constants: `[engine.js:SCRIPT_TYPES]` (`GLOBAL: 0`, `SCOPED: 1`, `PRESET: 2`), `[engine.js:SCRIPT_TYPE_UNKNOWN]` (`-1`), `[engine.js:regex_placement]` (`MD_DISPLAY`, `USER_INPUT`, `AI_OUTPUT`, `SLASH_COMMAND`, `WORLD_INFO`, `REASONING`), `[engine.js:substitute_find_regex]` (`NONE`, `RAW`, `ESCAPED`).
  - Cache: `[engine.js:RegexProvider]` (static `instance`, `get(regexString)`, `clear()`).
  - Script access & persistence: `[engine.js:getRegexScripts]`, `[engine.js:getScriptsByType]`, `[engine.js:saveScriptsByType]`, `[engine.js:getCurrentPresetAPI]`, `[engine.js:getCurrentPresetName]`.
  - Permission checks: `[engine.js:isScopedScriptsAllowed]`, `[engine.js:allowScopedScripts]`, `[engine.js:disallowScopedScripts]`, `[engine.js:isPresetScriptsAllowed]`, `[engine.js:allowPresetScripts]`, `[engine.js:disallowPresetScripts]`.
  - Execution: `[engine.js:getRegexedString]`, `[engine.js:runRegexScript]`.
- Extension entrypoint, presets, & UI (`index.js`):
  - Exports: `[index.js:init]` (activation hook) and re-exported `[index.js:getRegexScripts]`.
  - Preset management: `[index.js:RegexPresetManager]` (`captureCurrentState`, `hasStateChanged`, `updateStoredState`, `checkUnsavedChanges`, `setupEventListeners`, `registerSlashCommands`, `renderPresetList`, `applyPresetList`, `applyPreset`, `savePreset`, `deletePreset`).
  - Script & UI operations: `[index.js:saveRegexScript]`, `[index.js:deleteRegexScript]`, `[index.js:moveRegexScript]`, `[index.js:loadRegexScripts]`, `[index.js:onRegexEditorOpenClick]`, `[index.js:onRegexDebuggerOpenClick]`, `[index.js:executeRegexScriptForDebugging]`, `[index.js:populateDebuggerRuleList]`, `[index.js:migrateSettings]`, `[index.js:onRegexImportFileChange]`, `[index.js:onRegexImportObjectChange]`.
  - Slash commands registered in `[index.js:init]` and `[index.js:RegexPresetManager.registerSlashCommands]`: `/regex`, `/regex-state`, `/regex-toggle`, and `/regex-preset`.
- HTML templates & styles: `[dropdown.html]`, `[editor.html]`, `[debugger.html]`, `[scriptTemplate.html]`, `[importTarget.html]`, `[embeddedScripts.html]`, `[presetEmbeddedScripts.html]`, `[style.css]`, `[debugger.css]`.

## Invariants
- `[engine.js:RegexProvider]`: Bounds its in-memory LRU cache to `#maxSize = 1000` entries and resets `regex.lastIndex = 0` on `global` or `sticky` `RegExp` instances on every `get()` hit.
- `[engine.js:getScriptsByType]`, `[engine.js:getRegexedString]`: When `allowedOnly: true` (always used by `getRegexedString`), `SCOPED` scripts require character avatar membership in `extension_settings.character_allowed_regex` and `PRESET` scripts require preset membership in `extension_settings.preset_allowed_regex[apiId]`.
- `[engine.js:getRegexedString]`: Returns `rawString` unchanged when the extension is disabled, `rawString` is empty, or `placement === undefined` (and returns `''` if `typeof rawString !== 'string'`); filters scripts by ephemerality (`markdownOnly`/`promptOnly`), `runOnEdit`, `minDepth`/`maxDepth`, and `placement`.
- `[engine.js:runRegexScript]`: Skips disabled or empty-pattern scripts, supports macro substitution (`NONE`, `RAW`, `ESCAPED` via `[engine.js:sanitizeRegexMacro]`), normalizes `{{match}}` to `$0` before capture group expansion, and applies `trimStrings` + `substituteParams`.
- `[index.js:migrateSettings]`: Ensures every script has a UUID `id` and array `placement`, and migrates legacy `regex_placement.MD_DISPLAY` and legacy placement `4` entries.
- `[index.js:saveRegexScript]`, `[index.js:onRegexImportObjectChange]`: Rejects scripts without `scriptName`; imports overwrite `regexScript.id = uuidv4()` to prevent ID collisions; scoped editor/move/toggle operations reject missing character (`this_chid === undefined`) or active group chats (`selected_group`).
- `[index.js:checkCharEmbeddedRegexScripts]`, `[index.js:checkPresetEmbeddedRegexScripts]`: Prompt once per unapproved character avatar or API preset using `accountStorage` keys (`AlertRegex_${avatar}`, `AlertRegex_${apiId}_${name}`) before enabling embedded scripts.

## Side Effects
- Settings & persistence: Mutates `extension_settings.regex`, `extension_settings.regex_presets`, `extension_settings.character_allowed_regex`, and `extension_settings.preset_allowed_regex` (`saveSettingsDebounced()`), plus character extension field `regex_scripts` (`writeExtensionField`) and preset extension field `regex_scripts` (`presetManager.writePresetExtensionField`).
- `accountStorage` mutations: Reads, writes, renames, and deletes `AlertRegex_*` acknowledgment keys.
- DOM & UI mutations: Renders dropdowns, script lists, sortable containers (`#saved_regex_scripts`, `#saved_scoped_scripts`, `#saved_preset_scripts`, debugger rule lists), editor/debugger/confirmation popups (`callGenericPopup`, `Popup`), `toastr` notices, JSON file downloads (`download`), and triggers `reloadCurrentChat()` on script/preset changes.
- EventBus & commands: Subscribes to `MAIN_API_CHANGED`, `CHAT_CHANGED`, `CHARACTER_DELETED`, `PRESET_RENAMED_BEFORE`, `PRESET_CHANGED`, and `PRESET_DELETED` on `eventSource`; registers `/regex`, `/regex-state`, `/regex-toggle`, and `/regex-preset` in `SlashCommandParser`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
