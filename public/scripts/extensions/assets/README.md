# Assets Extension

## Overview
Built-in SillyTavern extension (`[manifest.json:display_name]` `"Assets"`, `[index.js:MODULE_NAME]` `'assets'`) that loads remote JSON asset catalogs, renders a searchable and filterable extension/asset manager drawer and character browser popup, supports audio/URL previews, and installs or deletes extensions, characters, and audio assets via SillyTavern extension APIs and server asset endpoints.

## Interface
- `[manifest.json:hooks]`: Activation hook `{ "activate": "init" }` (`[manifest.json:loading_order]` `15`, `[manifest.json:js]` `"index.js"`, `[manifest.json:css]` `"style.css"`).
- `[index.js:MODULE_NAME]`: Exported module identifier `'assets'`.
- `[index.js:init]`: Exported async entrypoint; renders `[window.html:#assets_ui]` into `#assets_container`, registers `event_types.OPEN_CHARACTER_LIBRARY` listener on `eventSource`, and binds catalog connect, filter, and character browser handlers.
- `[index.js:ASSETS_JSON_URL]`: Default remote catalog URL (`'https://raw.githubusercontent.com/SillyTavern/SillyTavern-Content/main/index.json'`).
- `[index.js:KNOWN_TYPES]`: Supported asset category map (`extension`, `character`, `ambient`, `bgm`, `blip`).
- UI templates and styles: `[window.html:#assets_ui]`, `[window.html:#assets-json-url-field]`, `[window.html:#assets-connect-button]`, `[window.html:#assets_filters]`, `[window.html:#assets_menu]`, `[installation.html:.assets-list-extensions-official]`, `[installation.html:.assets-list-extensions-community]`, `[market.html:.contestWinners]`, `[market.html:.featuredCharacters]`, `[character.html:.characterAsset]`, and `[style.css]`.

## Invariants
- `[index.js:init]` and `[index.js:openCharacterBrowser]` gate catalog fetches with `isValidUrl`; `[index.js:createAssetBlock]` coerces invalid `asset.url` values to `''`.
- `[index.js:downloadAssetsList]` and `[index.js:openCharacterBrowser]` require the parsed catalog payload to be an `Array` containing items with `id`, `name`, `description`, `url`, and `type` (plus optional `tool`, `highlight`).
- `[index.js:populateAssetsMenu]` sorts `'extension'` first among asset types and pre-selects `'extension'` in `#assets_type_select` if present; `[index.js:buildAssetTypeSection]` and `[index.js:openCharacterBrowser]` sort items alphabetically by `name`, and `extension` entries are partitioned by `isOfficialExtension(asset.url)`.
- `[index.js:createAssetBlock]` sanitizes `name`/`id` and `description` with `DOMPurify.sanitize` before `.text(...)` insertion; `[index.js:init]` escapes `url.href` with `escapeHtml` in the confirmation prompt.
- `[index.js:isAssetInstalled]` determines installed state per category: `extension` checks `extensionNames` starting with `'third-party/'` (prefix stripped), `character` checks `getContext().characters` `avatar` filenames, and other categories check `[index.js:currentAssets]`.
- `[index.js:createAssetButton]` and `[index.js:openCharacterBrowser]` block deletion for `'character'` assets, display `toastr.error`, and delegate navigation to `SlashCommandParser.commands.go.callback`.
- `[index.js:previewAsset]` intercepts links ending in `.mp3`, `.ogg`, or `.wav` and toggles pause/clear when clicking the currently playing `previewAudio.src`.

## Side Effects
- **Network requests**: `fetch(url, { cache: 'no-cache' })` in `[index.js:downloadAssetsList]` and `[index.js:openCharacterBrowser]`; `POST /api/assets/get` in `[index.js:updateCurrentAssets]`; `POST /api/assets/download` in `[index.js:installAsset]` (converting character blobs into `File` objects passed to `processDroppedFiles`); `POST /api/assets/delete` in `[index.js:deleteAsset]`.
- **Extension management**: `[index.js:installAsset]` calls `installExtension(url, false)` and `[index.js:deleteAsset]` calls `deleteExtension(filename)` for `'extension'` assets.
- **Storage & state**: Reads/writes `accountStorage` keys `` `Assets_SkipConfirm_${getStringHash(url.href)}` `` in `[index.js:init]`; mutates module state `[index.js:availableAssets]`, `[index.js:currentAssets]`, and `[index.js:previewAudio]`.
- **DOM & UI**: Populates `#assets_container`, `#assets_menu`, and `#assets_type_select`, updates `#assets-connect-button` status classes, flashes `#third_party_extension_button` via `flashHighlight`, opens character browser popups via `callGenericPopup`, plays/pauses `Audio`, and emits `toastr.info` / `toastr.error` alerts.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
