# Data Bank (Chat Attachments) Extension

## Overview
Built-in SillyTavern extension (`[manifest.json:display_name]` `"Data Bank (Chat Attachments)"`, `[manifest.json:loading_order]` `3`) that registers Data Bank `/db*` slash commands, injects Data Bank and Attach File wand menu buttons, cleans up character and legacy attachment settings across lifecycle events, and provides HTML/CSS templates for the Data Bank manager, file drop/move dialogs, notepad, and web/wiki/YouTube scrapers.

## Interface
- `[manifest.json:hooks]`: Activation hook `{ "activate": "init" }` (`[manifest.json:js]` `"index.js"`, `[manifest.json:css]` `"style.css"`).
- `[index.js:init]`: Exported async entrypoint; injects `[manage-button.html:#manageAttachments]` into `#data_bank_wand_container` and `[attach-button.html:#attachFile]` into `#attach_file_wand_container`, binds `eventSource` listeners, and registers slash commands.
- Slash commands registered in `[index.js:init]`:
  - `/db` (aliases `databank`, `data-bank`): triggers `#manageAttachments` click.
  - `/db-list` (aliases `databank-list`, `data-bank-list`, callback `[index.js:listDataBankAttachments]`): lists attachments (`source`, `field`), returns `ARGUMENT_TYPE.LIST`.
  - `/db-get` (aliases `databank-get`, `data-bank-get`, callback `[index.js:getDataBankText]`): retrieves attachment text by name or URL, returns `ARGUMENT_TYPE.STRING`.
  - `/db-add` (aliases `databank-add`, `data-bank-add`, callback `[index.js:uploadDataBankAttachment]`): uploads a `text/plain` attachment (`source`, `name`), returns URL.
  - `/db-update` (aliases `databank-update`, `data-bank-update`, callback `[index.js:updateDataBankAttachment]`): replaces an existing attachment (`source`, `name`, `url`), returns new URL.
  - `/db-disable` / `/db-enable` (aliases `databank-disable`/`data-bank-disable`, `databank-enable`/`data-bank-enable`, callbacks `[index.js:disableDataBankAttachment]`, `[index.js:enableDataBankAttachment]`): toggles attachment disabled state.
  - `/db-delete` (aliases `databank-delete`, `data-bank-delete`, callback `[index.js:deleteDataBankAttachment]`): deletes an attachment (`source`).
- Event handlers registered in `[index.js:init]`: `event_types.APP_READY` -> `[index.js:cleanUpAttachments]`, `event_types.CHARACTER_DELETED` -> `[index.js:cleanUpCharacterAttachments]`, `event_types.CHARACTER_RENAMED` -> `[index.js:handleCharacterRename]`.
- UI templates and styles: `[attach-button.html]`, `[manage-button.html]`, `[manager.html:.dataBankAttachments]`, `[files-dropped.html]`, `[move-attachment.html]`, `[notepad.html]`, `[fandom-scrape.html]`, `[mediawiki-scrape.html]`, `[web-scrape.html]`, `[youtube-scrape.html]`, and `[style.css]` (bulk-edit `:has()` rules and `.attachmentListItem.disabled`).

## Invariants
- `[index.js:TYPES]` restricts valid attachment sources to `['global', 'character', 'chat']`; `[index.js:FIELDS]` restricts list fields to `['name', 'url']`.
- `[index.js:getAttachments]` always passes `true` to `getDataBankAttachments(true)` / `getDataBankAttachmentsForSource(source, true)` so disabled attachments remain inspectable and addressable.
- `[index.js:getAttachmentByField]` matches trimmed, case-insensitive values against `it.url` before `it.name`; `[index.js:getAttachmentByFields]` returns the first match across candidate fields (`[args?.url, args?.name]` in `[index.js:updateDataBankAttachment]`).
- `[index.js:uploadDataBankAttachment]`, `[index.js:updateDataBankAttachment]`, and `[index.js:deleteDataBankAttachment]` default `source` to `'chat'` when omitted or invalid; `[index.js:uploadDataBankAttachment]` defaults `name` to `new Date().toLocaleString()`, and `[index.js:updateDataBankAttachment]` preserves `attachment.name` across delete-and-reupload.
- `[index.js:disableDataBankAttachment]` and `[index.js:enableDataBankAttachment]` guard against duplicate URLs or `-1` indices in `extension_settings.disabled_attachments`.
- `[index.js:init]` (`localEnumProviders.attachments`) throws if `source instanceof SlashCommandClosure`.
- `[index.js:cleanUpCharacterAttachments]` and `[index.js:handleCharacterRename]` require truthy avatar strings and array entries on `extension_settings.character_attachments`.

## Side Effects
- **Attachment server & file operations**: Delegates uploads, fetches, and deletions to `uploadFileAttachmentToServer`, `getFileAttachment`, and `deleteAttachment` from `../../chats.js` (`[index.js:uploadDataBankAttachment]`, `[index.js:updateDataBankAttachment]`, `[index.js:getDataBankText]`, `[index.js:deleteDataBankAttachment]`).
- **Settings mutations**: `[index.js:disableDataBankAttachment]` and `[index.js:enableDataBankAttachment]` mutate `extension_settings.disabled_attachments`; `[index.js:cleanUpAttachments]` strips legacy `.text` fields from `extension_settings.character_attachments` and `extension_settings.attachments`; `[index.js:cleanUpCharacterAttachments]` and `[index.js:handleCharacterRename]` delete or migrate `extension_settings.character_attachments[avatar]` and invoke `saveSettingsDebounced()`.
- **DOM & UI**: Appends `#manageAttachments` and `#attachFile` buttons into `#data_bank_wand_container` and `#attach_file_wand_container` (`[index.js:init]`), clicks `#manageAttachments` on `/db`, and shows `toastr.warning` on missing arguments or missing attachments.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
