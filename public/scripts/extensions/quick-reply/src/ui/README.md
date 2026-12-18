# Quick Reply UI Components

## Overview
UI layer for the Quick Reply extension, providing the chat bar / draggable popout button surface (`ButtonUi`) and the extension settings & set-editor panel (`SettingsUi`), along with nested context-menu widgets in `./ctx/README.md`.

## Interface
- `[ButtonUi.js:ButtonUi]` - Renders and mounts Quick Reply buttons either into `#send_form` (`#qr--bar`) or as a draggable popout (`#qr--popout` on `document.body`).
  - Lifecycle: `[ButtonUi.js:ButtonUi.render]`, `[ButtonUi.js:ButtonUi.unrender]`, `[ButtonUi.js:ButtonUi.show]`, `[ButtonUi.js:ButtonUi.hide]`, `[ButtonUi.js:ButtonUi.refresh]`, `[ButtonUi.js:ButtonUi.renderBar]`, `[ButtonUi.js:ButtonUi.renderPopout]`.
- `[SettingsUi.js:SettingsUi]` - Manages the Quick Reply settings drawer, global/chat/character set lists, and Quick Reply set CRUD/import/export/reorder controls.
  - Lifecycle & rendering: `[SettingsUi.js:SettingsUi.render]`, `[SettingsUi.js:SettingsUi.rerender]`, `[SettingsUi.js:SettingsUi.unrender]`, `[SettingsUi.js:SettingsUi.prepareDom]`, `[SettingsUi.js:SettingsUi.prepareGeneralSettings]`, `[SettingsUi.js:SettingsUi.prepareGlobalSetList]`, `[SettingsUi.js:SettingsUi.prepareChatSetList]`, `[SettingsUi.js:SettingsUi.prepareCharacterSetList]`, `[SettingsUi.js:SettingsUi.prepareQrEditor]`.
  - Set operations: `[SettingsUi.js:SettingsUi.selectQrSet]`, `[SettingsUi.js:SettingsUi.onQrSetChange]`, `[SettingsUi.js:SettingsUi.addQrSet]`, `[SettingsUi.js:SettingsUi.renameQrSet]`, `[SettingsUi.js:SettingsUi.duplicateQrSet]`, `[SettingsUi.js:SettingsUi.deleteQrSet]`, `[SettingsUi.js:SettingsUi.doDeleteQrSet]`, `[SettingsUi.js:SettingsUi.importQrSet]`, `[SettingsUi.js:SettingsUi.importSingleQrSet]`, `[SettingsUi.js:SettingsUi.exportQrSet]`.
  - Reordering & toggles: `[SettingsUi.js:SettingsUi.onIsEnabled]`, `[SettingsUi.js:SettingsUi.onIsCombined]`, `[SettingsUi.js:SettingsUi.onShowPopoutButton]`, `[SettingsUi.js:SettingsUi.onGlobalSetListSort]`, `[SettingsUi.js:SettingsUi.onChatSetListSort]`, `[SettingsUi.js:SettingsUi.onQrListSort]`, `[SettingsUi.js:SettingsUi.updateOrder]`.
- Subdirectory `./ctx/README.md` - Context-menu tree UI (`ContextMenu`, `SubMenu`, `MenuItem`, `MenuHeader`) used for nested right-click/context execution and `%%parent%%` macro chaining.

## Invariants
- `[ButtonUi.js:ButtonUi.show]`: Does not render or attach DOM elements when `!this.settings.isEnabled`.
- `[ButtonUi.js:ButtonUi.renderBar]`, `[ButtonUi.js:ButtonUi.renderPopout]`: Lazily cache `this.dom` / `this.popoutDom`, include `config.setList`, `chatConfig?.setList ?? []`, and `charConfig?.setList ?? []`, and filter to `link.isVisible` entries.
- `[SettingsUi.js:SettingsUi.rerender]`, `[SettingsUi.js:SettingsUi.render]`: `rerender()` is a no-op if `!this.dom`; `render()` fetches `/scripts/extensions/quick-reply/html/settings.html` only once per unrendered instance and warns if `!response.ok`.
- `[SettingsUi.js:SettingsUi.prepareChatSetList]`, `[SettingsUi.js:SettingsUi.prepareCharacterSetList]`: Render explicit empty-state messages when `settings.chatConfig` or `settings.charConfig` is null.
- `[SettingsUi.js:SettingsUi.renameQrSet]`, `[SettingsUi.js:SettingsUi.duplicateQrSet]`, `[SettingsUi.js:SettingsUi.addQrSet]`, `[SettingsUi.js:SettingsUi.importSingleQrSet]`: Enforce non-empty unique set names; `renameQrSet` and `duplicateQrSet` abort via `toastr.error` on collision, while `addQrSet` and `importSingleQrSet` require `Popup.show.confirm` before overwriting an existing set.
- `[SettingsUi.js:SettingsUi.importSingleQrSet]`: Requires `Number.isInteger(props.version) && typeof props.name == 'string'` before instantiating `QuickReplySet`.
- `[SettingsUi.js:SettingsUi.doDeleteQrSet]`: Cleans up references to the deleted set from `settings.config.setList`, `settings.chatConfig.setList`, and `settings.charConfig.setList`.
- `[SettingsUi.js:SettingsUi.prepareQrEditor]`: Guards `#qr--color` change handling against detached DOM (`!this.dom.closest('body')`) and skips the initial color picker initialization event.

## Side Effects
- `[ButtonUi.js:ButtonUi.show]`, `[ButtonUi.js:ButtonUi.renderBar]`, `[ButtonUi.js:ButtonUi.renderPopout]`, `[ButtonUi.js:ButtonUi.unrender]`: Appends `#qr--bar` into `#send_form` or `#qr--popout` into `document.body`, enables dragging via `dragElement` and `loadMovingUIState()`, and persists `settings.isPopout` via `this.settings.save()`.
- `[SettingsUi.js:SettingsUi.render]`: Fetches `/scripts/extensions/quick-reply/html/settings.html` (`cache: 'no-store'`).
- `[SettingsUi.js:SettingsUi.prepareQrEditor]`, `[SettingsUi.js:SettingsUi.onQrSetChange]`: Binds DOM event listeners, initializes jQuery UI `.sortable()` on `#qr--set-qrList`, reads clipboard via `navigator.clipboard.readText()`, and reads `.json` files via dynamically created `<input type="file">`.
- `[SettingsUi.js:SettingsUi.exportQrSet]`: Triggers browser download of a JSON `Blob` via `URL.createObjectURL` and `URL.revokeObjectURL`.
- Mutates `this.settings` (`save()`), `QuickReplySet.list`, and `this.currentQrSet` (`save()`, `updateColor()`, `delete()`), and opens `Popup` confirmation/input modals and `toastr` alerts.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
