# Gallery Extension

## Overview
Built-in SillyTavern extension (`[manifest.json:display_name]` `"Gallery"`, `[manifest.json:version]` `"1.5.0"`, `[manifest.json:loading_order]` `6`) that renders a draggable, resizable media gallery (`#gallery`) for browsing, sorting, uploading, and deleting per-character or per-group images and videos via lazy-loaded `nanogallery2` (`[jquery.nanogallery2.min.js]`, `[nanogallery2.woff.min.css]`), and spawns draggable standalone image/video viewer windows (`#draggable_*`).

## Interface
- `[manifest.json:hooks]`: Activation hook `{ "activate": "init" }` (`[manifest.json:js]` `"index.js"`, `[manifest.json:css]` `"style.css"`).
- `[index.js:init]`: Exported async entrypoint; runs `[index.js:initSettings]`, injects `#show_char_gallery` into `#char-management-dropdown` and `#show_gallery_wand_button` into `#gallery_wand_container` / `#extensionsMenu`, binds `eventSource` listeners (`CHARACTER_RENAMED`, `CHARACTER_DELETED`, `CHARACTER_MANAGEMENT_DROPDOWN`), and registers slash commands.
- Slash commands registered in `[index.js:init]`:
  - `/show-gallery` (alias `sg`): opens the gallery via `[index.js:showCharGallery]`.
  - `/list-gallery` (alias `lg`, callback `[index.js:listGalleryCommand]`): returns JSON-stringified array of media URLs for optional `char` or `group` arguments (or active chat).
- Event hooks and delegates:
  - Emits `[index.js:CUSTOM_GALLERY_REMOVED_EVENT]` (`'galleryRemoved'`) from `[index.js:mutationObserver]` when `#gallery` is removed from `document.body`.
  - Subscribes to `'resizeUI'`, `event_types.CHAT_CHANGED`, and `[index.js:CUSTOM_GALLERY_REMOVED_EVENT]` in `[index.js:initGallery]` for cleanup and `nanogallery2('resize')`.
  - Global delegated click handler on `#movingDivs` for `.dragClose` (`[index.js:makeDragImg]` viewer dismissal).
- Settings keys (`context.extensionSettings.gallery` via `[index.js:defaultSettings]`): `folders` (avatar-to-folder override map) and `sort` (`[index.js:SORT]`: `nameAsc`, `nameDesc`, `dateDesc`, `dateAsc`, default `'dateAsc'`).
- Assets & styles: `[index.i18n.html]` (`data-i18n="Show Gallery"`), `[style.css]`, `[jquery.nanogallery2.min.js]` (nanogallery2 v3.0.5), and `[nanogallery2.woff.min.css]`.

## Invariants
- `[index.js:firstTime]` ensures `nanogallery2` CSS/JS loading via `loadFileToDocument` and onboarding `toastr.info` run only on first gallery open (`[index.js:showCharGallery]`).
- `[index.js:updateGalleryFolder]` and `[index.js:restoreGalleryFolder]` throw when `context.groupId` is set, `context.characterId === undefined`, or `char.avatar` is missing (`updateGalleryFolder` also rejects empty `newUrl` and deletes the override when `newUrl === name`; `restoreGalleryFolder` throws if no override exists).
- `[index.js:isVideo]` identifies videos using `VIDEO_EXTENSIONS` (`new RegExp('.' + ext + '$', 'i')`).
- `[index.js:makeMovable]` and `[index.js:makeDragImg]` require `#generic_draggable_template` and `#movingDivs`; `[index.js:sanitizeHTMLId]` and incrementing counters guarantee unique viewer element IDs (`draggable_${id}[_${counter}]`).
- `[index.js:initGallery]` computes `galleryMaxRows` clamped between `1` and `10` from `window.innerHeight` and suppresses `dragstart` on gallery and viewer images.
- `[index.js:deleteModeActive]` persists across gallery refreshes triggered by `[index.js:viewWithDragbox]` item deletion.

## Side Effects
- **Media server APIs**: `POST /api/images/list` (`[index.js:getGalleryItems]`, generating video thumbnails via `getVideoThumbnail`), `POST /api/images/folders` (`[index.js:getGalleryFolders]`), `saveBase64AsFile` uploads (`[index.js:uploadFile]` via file picker or `DragAndDropHandler`), and `deleteMediaFromServer` (`[index.js:deleteGalleryItem]` after `Popup.show.confirm`).
- **Settings mutations**: Mutates `context.extensionSettings.gallery` (`folders`, `sort`) and calls `context.saveSettingsDebounced()` (`[index.js:initSettings]`, `[index.js:setSortOrder]`, `[index.js:updateGalleryFolder]`, `[index.js:restoreGalleryFolder]`, `[index.js:init]`).
- **DOM & lifecycle**: Dynamically loads `nanogallery2` CSS/JS into document, mounts/removes `#gallery` and `.galleryImageDraggable` elements in `#movingDivs`, invokes `loadMovingUIState()`, `dragElement()`, and jQuery UI `.autocomplete()`, attaches `MutationObserver` on `document.body`, and fires `toastr` and `Popup.show.confirm` dialogs.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
