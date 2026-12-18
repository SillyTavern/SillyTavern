# Quick Reply Context Menu UI

## Overview
UI components that build and render nested right-click/context menus for Quick Replies (`ContextMenu`, `SubMenu`, `MenuItem`, `MenuHeader`). Recursively constructs a menu tree from a `QuickReply`'s linked `QuickReplyContextLink` sets, handles chained message composition with `%%parent%%` macro substitution, and clamps submenu positioning to the viewport.

## Interface
- `[ContextMenu.js:ContextMenu]` - Top-level context menu overlay (`div.ctx-blocker` + `ul.list-group.ctx-menu`); methods `[ContextMenu.js:ContextMenu.build]`, `[ContextMenu.js:ContextMenu.render]`, `[ContextMenu.js:ContextMenu.show]`, `[ContextMenu.js:ContextMenu.hide]`, `[ContextMenu.js:ContextMenu.toggle]`.
- `[MenuHeader.js:MenuHeader]` - Non-interactive section header extending `MenuItem` (`li.list-group-item.ctx-header`) with `[MenuHeader.js:MenuHeader.render]`.
- `[MenuItem.js:MenuItem]` - Menu entry (`li.list-group-item.ctx-item`) with icon, label, optional expander (`div.ctx-expander`), and nested `SubMenu`; methods `[MenuItem.js:MenuItem.render]`, `[MenuItem.js:MenuItem.expand]`, `[MenuItem.js:MenuItem.collapse]`, `[MenuItem.js:MenuItem.toggle]`.
- `[SubMenu.js:SubMenu]` - Nested submenu container (`ul.list-group.ctx-menu.ctx-sub-menu`) with `[SubMenu.js:SubMenu.render]`, `[SubMenu.js:SubMenu.show]`, `[SubMenu.js:SubMenu.hide]`, `[SubMenu.js:SubMenu.toggle]`.

## Invariants
- `[ContextMenu.js:ContextMenu.build]`: Skips context links where `!cl.set` and guards against cyclic set references by checking `!hierarchy.includes(cl.set)` before recursing.
- `[ContextMenu.js:ContextMenu.build]`: When a Quick Reply's own set is linked (`cl.set.qrList.includes(qr)`), only hidden items with icons (`subQr.isHidden && !!subQr.icon`) are shown; otherwise only non-hidden items (`!subQr.isHidden`) are shown.
- `[ContextMenu.js:ContextMenu.build]`: Chained context links (`cl.isChained`) concatenate parent messages with ` | ` and resolve `/%%parent(-\d+)?%%/g` placeholders on click using `nextLabelHierarchy` against a cloned `QuickReply` instance.
- `[ContextMenu.js:ContextMenu.constructor]`: Only top-level `itemList` entries receive `item.onExpand` to collapse sibling top-level items.
- `[ContextMenu.js:ContextMenu.show]`, `[SubMenu.js:SubMenu.show]`: Guard against duplicate mounting by returning early if `this.isActive` is already `true`; all `render()` methods lazily construct `this.root` only when `!this.root`.
- `[MenuItem.js:MenuItem.render]`: Falls back to `this.value` when `this.title` is empty (`this.title || this.value`) and hides icon/label elements with `.qr--hidden` based on `this.icon` and `this.showLabel`.
- `[MenuItem.js:MenuItem.toggle]`: Calls `this.expand()` when `this.subMenu.isActive` is truthy and `this.collapse()` otherwise (requires `this.subMenu` to be initialized).

## Side Effects
- `[ContextMenu.js:ContextMenu.show]` and `[ContextMenu.js:ContextMenu.hide]`: Appends `div.ctx-blocker` to `document.body` (mutating `this.menu.style.bottom` and `this.menu.style.left`) and removes it on backdrop click or `hide()`.
- `[ContextMenu.js:ContextMenu.build]`: Clicking a menu item stops propagation and executes `cl.set.execute(finalQr)`.
- `[MenuItem.js:MenuItem.render]`: Attaches `click`, `mouseover`, and `mouseleave` DOM listeners to drive item execution, `SubMenu` display, and expansion.
- `[SubMenu.js:SubMenu.show]`: Appends submenu to parent `MenuItem`, logs viewport/rect debug info (`console.log`), and mutates `this.root.style.{top,left,right}` inside `requestAnimationFrame` to clamp within `window.innerHeight - 5` and `window.innerWidth - 5`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
