# Image Captioning Extension

## Overview
Built-in SillyTavern extension (`[manifest.json:display_name]` `"Image Captioning"`, `[index.js:MODULE_NAME]` `'caption'`, `[manifest.json:loading_order]` `4`) that generates text captions for images and supported videos via local, Extras, Horde, or multimodal LLM backends, formats captions with a customizable template, and posts captioned media to chat, updates existing message media attachments, or returns raw captions via `/caption`.

## Interface
- `[manifest.json:hooks]`: Activation hook `{ "activate": "init" }` (`[manifest.json:optional]` `["caption"]`, `[manifest.json:js]` `"index.js"`, `[manifest.json:css]` `"style.css"`).
- `[index.js:MODULE_NAME]`: Exported module identifier `'caption'`.
- `[index.js:init]`: Exported async entrypoint; renders `[settings.html:.caption_settings]` into `#caption_container`, adds hidden upload form `#img_form` (`#img_file`) and wand button `#send_picture`, runs `[index.js:migrateSettings]`, binds settings and `.mes_img_caption` listeners, registers `eventSource` listeners (`MESSAGE_SENT`, `MESSAGE_FILE_EMBEDDED` -> `[index.js:onMessageEvent]`), registers `/caption`, and adds `'caption'` to `document.body.classList`.
- Slash command `/caption` (`[index.js:captionCommandCallback]`): Named args `quiet` (boolean, default `'false'`), `mesId` (number, `commonEnumProviders.messages()`), `index` (number, `commonEnumProviders.messageMedia()`, default `0`), and unnamed `prompt` (string); returns caption string.
- Settings keys (`extension_settings.caption.*` in `[index.js:init]` / `[index.js:migrateSettings]`): `source` (`'local' | 'multimodal' | 'extras' | 'horde'`), `multimodal_api`, `multimodal_model`, `prompt` (default `[index.js:PROMPT_DEFAULT]`), `template` (default `[index.js:TEMPLATE_DEFAULT]`), `show_in_chat`, `refine_mode`, `allow_reverse_proxy`, `prompt_ask`, `auto_mode`, `alt_endpoint_enabled`, `alt_endpoint_url`, `ollama_custom_model`, `custom_model`.
- UI templates and styles: `[settings.html]` (`#caption_source`, `#caption_multimodal_block`, `#caption_multimodal_api`, `#caption_multimodal_model`, `#caption_refresh_models`, `#caption_prompt`, `#caption_template`, `#caption_auto_mode`, `#caption_refine_mode`, `#caption_show_in_chat`) and `[style.css:#img_form]`.

## Invariants
- `[index.js:migrateSettings]` converts legacy `local` boolean to `source`, migrates `source === 'openai'` to `multimodal` (`openai` / `'gpt-5.6-luna'`), and remaps deprecated Google/Vertex preview model IDs via `[index.js:GOOGLE_MODEL_MIGRATIONS]`.
- `[index.js:wrapCaptionTemplate]` verifies `/{{caption}}/i` exists in the template (appending `' {{caption}}'` if missing), expands macros via `substituteParams`, and aborts with an error if `refine_mode` popup input is cancelled or cleared.
- `[index.js:isVideoCaptioningAvailable]` permits video captioning only when `source === 'multimodal'` and `multimodal_api` is `'google'`, `'vertexai'`, or `'zai'`; `[index.js:getCaptionForFile]`, `[index.js:captionExistingMessage]`, `[index.js:captionCommandCallback]`, and `[index.js:onMessageEvent]` reject `MEDIA_TYPE.AUDIO` and block video when unsupported.
- `[index.js:onMessageEvent]` auto-captions only when `extension_settings.caption.auto_mode` is true and the attachment has `source === MEDIA_SOURCE.UPLOAD` and `!mediaAttachment.captioned`.
- `[index.js:captionExistingMessage]` clamps/resets invalid or out-of-bounds `mediaIndex` values to `0`; `.mes_img_caption` click handler in `[index.js:init]` skips concurrent recaptioning while `.mes_img, .mes_video` has `'fa-fade'`.
- `[index.js:addSendPictureButton]` enforces provider secret/endpoint readiness before opening the file picker; `[index.js:addRemoteEndpointModels]` queries models only when `source === 'multimodal' && multimodal_api === api` and deduplicates options by `(value, dataset.type)`.

## Side Effects
- **Caption & model API calls**: `[index.js:doCaptionRequest]` invokes `POST /api/extra/caption` (`[index.js:captionLocal]`), `POST <extras>/api/caption` via `doExtrasFetch` (`[index.js:captionExtras]`), `POST /api/horde/caption-image` (`[index.js:captionHorde]`), or `getMultimodalCaption` from `../shared.js` (`[index.js:captionMultimodal]`). `[index.js:addRemoteEndpointModels]` POSTs to `/api/openrouter/models/multimodal` and `/api/backends/chat-completions/multimodal-models/*` endpoints. `[index.js:captionExistingMessage]` and `[index.js:captionCommandCallback]` fetch existing attachment URLs as `File` blobs.
- **Chat & file persistence**: `[index.js:getCaptionForFile]` calls `saveBase64AsFile` when `!quiet`; `[index.js:sendCaptionedMessage]` marks `chat_metadata.tainted = true`, pushes a `ChatMessage` with `extra.media`, emits `MESSAGE_SENT` and `USER_MESSAGE_RENDERED`, calls `context.saveChat()`, and triggers `scrollOnMediaLoad()`. `[index.js:captionExistingMessage]` mutates `message.mes`, `message.extra.inline_image`, and `mediaAttachment` (`title`, `captioned`, `append_title`), then calls `appendMediaToMessage` and `saveChatConditional()`.
- **Settings & DOM**: Mutates `extension_settings.caption` and calls `saveSettingsDebounced()`; injects `#caption_container`, `#img_form`, and `#send_picture` UI elements; swaps spinner/image icons (`[index.js:setSpinnerIcon]`, `[index.js:setImageIcon]`); triggers `Popup.show.input`, `callGenericPopup`, and `toastr.error`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
