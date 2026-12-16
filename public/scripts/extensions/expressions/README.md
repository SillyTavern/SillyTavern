# Character Expressions Extension

## Overview
Built-in SillyTavern extension (`[manifest.json:display_name]` `"Character Expressions"`, `[index.js:MODULE_NAME]` `'expressions'`, `[manifest.json:loading_order]` `6`) that classifies character message emotions via local, Extras (deprecated), Main LLM, or WebLLM backends and displays animated character sprite overlays or multi-character Visual Novel (VN) stage sprites with custom expressions, folder overrides, and sprite pack management.

## Interface
- `[manifest.json:hooks]`: Activation hook `{ "activate": "init" }` (`[manifest.json:optional]` `["classify"]`, `[manifest.json:js]` `"index.js"`, `[manifest.json:css]` `"style.css"`).
- Exported symbols in `index.js`:
  - `[index.js:MODULE_NAME]`: `'expressions'`.
  - `[index.js:lastExpression]`: `{[characterName: string]: string}` tracking last expression per character.
  - `[index.js:init]`: Extension entrypoint; builds `#expression-wrapper` and `#visual-novel-wrapper`, runs `[index.js:migrateSettings]`, renders `[settings.html]`, starts `ModuleWorkerWrapper` polling (`[index.js:UPDATE_INTERVAL]` `2000`ms), binds `eventSource` (`CHAT_CHANGED`, `MOVABLE_PANELS_RESET`, `GROUP_UPDATED`), and registers slash commands and macros.
  - `[index.js:visualNovelUpdateLayers]`: Computes VN speaker `z-index` ordering and horizontal positioning across `#visual-novel-wrapper`.
  - `[index.js:sendExpressionCall]`: Dispatches sprite updates in VN mode or single-character mode (`[index.js:setExpression]`).
  - `[index.js:getExpressionLabel]`: Classifies input text via `[index.js:EXPRESSION_API]` (`local: 0`, `extras: 1`, `llm: 2`, `webllm: 3`, `none: 99`).
  - `[index.js:getExpressionsList]`: Returns default + custom expression labels (optionally filtered to available sprites).
- Slash commands registered in `[index.js:init]`: `/expression-set` (`sprite`, `emote` -> `[index.js:setSpriteSlashCommand]`), `/expression-fallback` (`[index.js:setFallBackExpressionSlashCommand]`), `/expression-folder-override` (`spriteoverride`, `costume` -> `[index.js:setSpriteFolderCommand]`), `/expression-last` (`lastsprite` -> `[index.js:getLastExpression]`), `/expression-list` (`expressions` -> `[index.js:getExpressionListSlashCommand]`), `/expression-classify` (`classify` -> `[index.js:classifyCallback]`), and `/expression-upload` (`uploadsprite` -> `[index.js:uploadSpriteCommand]`).
- Macros registered in `[index.js:init]`: `defaultExpression`, `lastExpression`, and `availableExpressions` (via `macros.register` when `power_user.experimental_macro_engine` is enabled, else `MacrosParser.registerMacro`).
- UI templates and styles: `[settings.html]`, `[list-item.html]`, `[add-custom-expression.html]`, `[remove-custom-expression.html]`, `[templates/upload-expression.html]`, and `[style.css]`.

## Invariants
- `[index.js:moduleWorker]` exits early when no chat/character is active, when `extras` lacks `'classify'`, when sprite cache is empty and `!showDefault`, when `lastCharacter`/`lastMessage` has not changed, when `llm` streaming is unfinished, when `inApiCall` is true, or when non-group streaming is within `[index.js:STREAMING_UPDATE_INTERVAL]` (`10000`ms) of `lastServerResponseTime`.
- `[index.js:visualNovelUpdateLayers]` excludes `group.disabled_members` from `layerIndices`, preserves dragged or `power_user.movingUIState`-positioned holders, and scales overlap proportionally if `totalWidth > containerWidth`.
- `[index.js:setImage]` and `[index.js:setExpression]` skip transitions when `prevExpressionSrc === spriteFile.imageSrc` or `img.hasClass('expression-animating')`, and enforce minimum `100`px holder dimensions during the `200`ms fade.
- `[index.js:onClickExpressionAddCustom]` accepts only lowercase `/^[a-z0-9-_]+$/` names that do not duplicate or prefix `[index.js:DEFAULT_EXPRESSIONS]`; `[index.js:validateExpressionSpriteName]` requires sprite names matching `^${expression}(?:[-\\.].*?)?$`.
- `[index.js:migrateSettings]` keeps `showDefault` and `fallback_expression` mutually exclusive and migrates legacy `local` settings to `api = EXPRESSION_API.local`.
- `[index.js:getLastExpression]` throws if `characterName` is not a string; `[index.js:onTextGenSettingsReady]` injects JSON schema using `[index.js:DEFAULT_EXPRESSIONS]`.

## Side Effects
- **Network & generation requests**: `GET /api/sprites/get` (`[index.js:getSpritesList]`), `POST /api/sprites/upload` and `POST /api/sprites/upload-zip` (`[index.js:handleFileUpload]`, `[index.js:uploadSpriteCommand]`, `[index.js:onClickExpressionUploadPackButton]`), `POST /api/sprites/delete` (`[index.js:onClickExpressionDelete]`), no-cache image `fetch` (`[index.js:fetchImagesNoCache]`), `POST /api/extra/classify` / `labels` and `doExtrasFetch` calls (`[index.js:getExpressionLabel]`, `[index.js:getExpressionsList]`), `generateQuietPrompt` / `generateRaw` / `generateWebLlmChatPrompt`, and `globalThis.translate`.
- **Settings & cache mutations**: Mutates `extension_settings.expressions` and `extension_settings.expressionOverrides` with `saveSettingsDebounced()`; mutates module state `expressionsList`, `spriteCache`, `lastExpression`, `lastCharacter`, `lastMessage`, `inApiCall`, and `lastServerResponseTime`.
- **DOM & timers**: Appends `#expression-wrapper`, `#visual-novel-wrapper`, and settings into `#expressions_container`; renders/animates `.expression-holder` and `#image_list`; registers `eventSource.once(TEXT_COMPLETION_SETTINGS_READY, ...)` per LLM call and `setInterval(updateFunction, UPDATE_INTERVAL)`; emits `Popup` dialogs and `toastr` alerts.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
