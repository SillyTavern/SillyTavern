# Quick Reply API

## Overview
Programmatic JavaScript API (`QuickReplyApi`) for inspecting, executing, creating, updating, deleting, and toggling Quick Reply sets, individual Quick Replies, and nested context-menu links in SillyTavern's Quick Reply extension. Wraps `QuickReplySettings`, `QuickReplySet`, `QuickReply`, `QuickReplyContextLink`, and `SettingsUi` to expose a unified imperative interface for slash commands and external extensions.

## Interface
- `[QuickReplyApi.js:QuickReplyApi]` - Main API class constructed with `settings` (`QuickReplySettings`) and `settingsUi` (`SettingsUi`).
  - Lookup: `[QuickReplyApi.js:QuickReplyApi.getSetByQr]`, `[QuickReplyApi.js:QuickReplyApi.getSetByName]`, `[QuickReplyApi.js:QuickReplyApi.getQrByLabel]`.
  - Execution: `[QuickReplyApi.js:QuickReplyApi.executeQuickReplyByIndex]`, `[QuickReplyApi.js:QuickReplyApi.executeQuickReply]`.
  - Set visibility toggling: `[QuickReplyApi.js:QuickReplyApi.toggleGlobalSet]`, `[QuickReplyApi.js:QuickReplyApi.addGlobalSet]`, `[QuickReplyApi.js:QuickReplyApi.removeGlobalSet]`, `[QuickReplyApi.js:QuickReplyApi.toggleChatSet]`, `[QuickReplyApi.js:QuickReplyApi.addChatSet]`, `[QuickReplyApi.js:QuickReplyApi.removeChatSet]`.
  - Quick Reply CRUD: `[QuickReplyApi.js:QuickReplyApi.createQuickReply]`, `[QuickReplyApi.js:QuickReplyApi.updateQuickReply]`, `[QuickReplyApi.js:QuickReplyApi.deleteQuickReply]`.
  - Context menu CRUD: `[QuickReplyApi.js:QuickReplyApi.createContextItem]`, `[QuickReplyApi.js:QuickReplyApi.deleteContextItem]`, `[QuickReplyApi.js:QuickReplyApi.clearContextMenu]`.
  - Set CRUD: `[QuickReplyApi.js:QuickReplyApi.createSet]`, `[QuickReplyApi.js:QuickReplyApi.updateSet]`, `[QuickReplyApi.js:QuickReplyApi.deleteSet]`.
  - Listing: `[QuickReplyApi.js:QuickReplyApi.listSets]`, `[QuickReplyApi.js:QuickReplyApi.listGlobalSets]`, `[QuickReplyApi.js:QuickReplyApi.listChatSets]`, `[QuickReplyApi.js:QuickReplyApi.listQuickReplies]`, `[QuickReplyApi.js:QuickReplyApi.listAutomationIds]`.

## Invariants
- `[QuickReplyApi.js:QuickReplyApi.getQrByLabel]`: Uses loose equality (`==`) matching `it.id` when `Number.isInteger(label)` is true and `it.label` otherwise; returns `undefined` if the set does not exist.
- `[QuickReplyApi.js:QuickReplyApi.executeQuickReplyByIndex]`: Resolves `idx` across the flattened list of global (`this.settings.config.setList`) followed by chat (`this.settings.chatConfig?.setList ?? []`) Quick Replies and throws `Error` if out of bounds.
- `[QuickReplyApi.js:QuickReplyApi.toggleChatSet]`, `[QuickReplyApi.js:QuickReplyApi.addChatSet]`, `[QuickReplyApi.js:QuickReplyApi.removeChatSet]`: Silently return when `!this.settings.chatConfig`; otherwise throw `Error` if the named set does not exist (matching the global-set methods and CRUD methods).
- `[QuickReplyApi.js:QuickReplyApi.createQuickReply]` and `[QuickReplyApi.js:QuickReplyApi.updateQuickReply]`: `createQuickReply` defaults omitted string fields to `''` and boolean flags to `false`; `updateQuickReply` preserves existing `qr` properties via `??` and supports renaming via `props.newLabel`.
- `[QuickReplyApi.js:QuickReplyApi.createSet]` and `[QuickReplyApi.js:QuickReplyApi.updateSet]`: `createSet` replaces an existing set with the same name or inserts alphabetically into `QuickReplySet.list`; `updateSet` overwrites `disableSend`, `placeBeforeInput`, and `injectInput` with `?? false` rather than preserving prior values when omitted.
- `[QuickReplyApi.js:QuickReplyApi.listQuickReplies]`: Throws if the target set is not found (note: error template references `name` rather than parameter `setName`, producing a `ReferenceError` on missing sets).
- `[QuickReplyApi.js:QuickReplyApi.listAutomationIds]`: Returns deduplicated (`onlyUnique`) stringified non-empty `automationId` values across all sets.

## Side Effects
- Executes Quick Replies via `qr.onExecute()` (`[QuickReplyApi.js:QuickReplyApi.executeQuickReplyByIndex]`) and `qr.execute(args, false, false, options)` (`[QuickReplyApi.js:QuickReplyApi.executeQuickReply]`).
- Mutates `this.settings.config` and `this.settings.chatConfig` set lists via `addSet` and `removeSet`.
- Mutates `QuickReplySet.list`, `QuickReply` instances, and context links; triggers `qr.onUpdate()`, `qr.delete()`, `set.save()`, `set.delete()`, and `this.settingsUi.rerender()`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
