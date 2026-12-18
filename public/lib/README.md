# Client Vendor & Polyfill Libraries (`public/lib`)

## Overview
Browser-side third-party libraries, jQuery plugins, UI widgets, document/archive parsers, and compatibility polyfills loaded by the SillyTavern frontend (`public/`). Combines readable ESM/IIFE modules, Web Components, jQuery extensions, and pre-built minified vendor bundles.

## Interface
- `./structured-clone/README.md` - Subdirectory contract for `@ungap/structured-clone` (`structuredClone`, `serialize`, `deserialize`, `json.js`, and `monkey-patch.js`).

**Readable Polyfills, Utilities, & Plugins**
- `[dialog-polyfill.esm.js:dialogPolyfill]` and `[dialog-polyfill.css:.poly_dialog]` - ESM `<dialog>` polyfill (`registerDialog`, `forceRegisterDialog`, `reposition`, `needsCentering`, `isInlinePositionSetByStylesheet`, `DialogManager`, `dm`, `formSubmitter`, `imagemapUseValue`) and companion stylesheet (`.poly_dialog`, `.poly_dialog:not([open])`, `.poly_dialog + .backdrop`, `._poly_dialog_overlay`, `.poly_dialog.fixed`).
- `[eventemitter.js:EventEmitter]` - Named ESM export `EventEmitter(autoFireAfterEmit = [])` with `on`, `once`, `makeFirst`, `makeLast`, `removeListener`, async sequential `emit`, and synchronous `emitAndWait`.
- `[polyfill.js:Object.hasOwn]`, `[polyfill.js:Array.prototype.findLastIndex]`, `[polyfill.js:Array.prototype.toSorted]` - Conditional legacy Safari polyfills on `Object` and `Array.prototype`.
- `[pagination.js:$.fn.pagination]`, `[pagination.js:$.pagination]`, `[pagination.js:$.fn.addHook]`, `[pagination.js:$.fn.pagination.defaults]` - `pagination.js 2.6.0` jQuery plugin supporting sync (Array/Object/Function) and async (URL) pagination, string/numeric command dispatch (`'previous'`, `'next'`, `'first'`, `'last'`, `'go'`, `'disable'`, `'enable'`, `'refresh'`, `'show'`, `'hide'`, `'destroy'`, `'getSelectedPageNum'`, `'getCurrentPageNum'`, `'getTotalPage'`, `'getSelectedPageData'`, `'getCurrentPageData'`, `'isDisabled'`), and lifecycle/UI hooks.
- `[jquery.izoomify.js:$.fn.izoomify]`, `[jquery.izoomify.js:$.fn.izoomify.defaults]` - `jquery-izoomify 1.0` image hover/touch zoom plugin reading `data-izoomify-url`, `data-izoomify-magnify`, and `data-izoomify-duration` and tearing down via `izoomify.destroy`.
- `[jquery.ui.touch-punch.min.js:mouseProto]` - jQuery UI Touch Punch 1.0.9 patching `$.ui.mouse.prototype` (`_touchStart`, `_touchMove`, `_touchEnd`, `_mouseInit`, `_mouseDestroy`) and setting `$.touch` and `$.mspointer`.
- `[select2-search-placeholder.js:Defaults.defaults]` and `[select2-search-placeholder.js:SearchDropdown.prototype.render]` - Select2 extension adding `searchInputPlaceholder` and `searchInputCssClass` options.
- `[swiped-events.js:swiped]`, `[swiped-events.js:swiped-left]`, `[swiped-events.js:swiped-right]`, `[swiped-events.js:swiped-up]`, `[swiped-events.js:swiped-down]` - Touch swipe detector dispatching bubbling/cancelable `CustomEvent`s configured via `data-swipe-ignore`, `data-swipe-threshold`, `data-swipe-unit` (`px`/`vh`/`vw`), and `data-swipe-timeout`.

**Minified Vendor Bundles & Web Components**
- `[jquery-3.5.1.min.js:jQuery]` - jQuery v3.5.1 core DOM/AJAX library.
- `[jquery-ui.min.js:jQuery.ui]` - jQuery UI v1.13.2 (`widget.js`, `position.js`, `data.js`, `disable-selection.js`, `effect.js`, and effects).
- `[jquery-cookie-1.4.1.min.js:a.cookie]` and `[jquery-cookie-1.4.1.min.js:a.removeCookie]` - `jquery.cookie` v1.4.1 plugin.
- `[jquery.transit.min.js:t.transit]` - jQuery Transit v0.9.12 CSS transition/transform helper.
- `[cropper.min.js:Cropper]` and `[jquery-cropper.min.js:c.fn.cropper]` - Cropper.js v1.5.13 (`window.Cropper` / UMD) and jQuery Cropper v1.0.1 wrapper (`$.fn.cropper`).
- `[select2.min.js:t.fn.select2]` - Select2 4.1.0-rc.0 (`$.fn.select2` and `$.fn.select2.amd`).
- `[toastr.min.js:window.toastr]` and `[toastr.js.map:1]` - Toastr v2.1.3 toast notification library (`window.toastr` / AMD / CJS) with source map.
- `[jszip.min.js:JSZip]` - JSZip v3.10.1 archive reader/writer (UMD).
- `[epub.min.js:ePub]` - ePub.js bundle (UMD, expects `JSZip`).
- `[pdf.min.mjs:getDocument]` and `[pdf.worker.min.mjs:WorkerMessageHandler]` - Mozilla PDF.js (2024) ESM library (`getDocument`, `GlobalWorkerOptions`, `PDFWorker`, `TextLayer`, `AnnotationLayer`, `XfaLayer`, `version`, etc.) and dedicated worker ESM module (`WorkerMessageHandler`).
- `[toolcool-color-picker.js:toolcool-color-picker]` - Tool Cool Color Picker v1.0.14 registering `<toolcool-color-picker>` (plus internal sub-elements `-saturation`, `-hue`, `-alpha`, `-fields`, `-popup`) with observed attributes `color`, `popup-position`, `button-width`, `button-height`, and `button-padding`.

## Invariants
- **Script load order and globals**: `[jquery-ui.min.js:1-6]`, `[jquery-cookie-1.4.1.min.js:1-2]`, `[jquery-cropper.min.js:1-10]`, `[jquery.transit.min.js:1]`, `[select2.min.js:1-2]`, `[toastr.min.js:1-6]`, `[pagination.js:14-16]`, and `[jquery.izoomify.js:216]` require `jQuery` to be loaded first. `[select2-search-placeholder.js:3]` additionally requires `$.fn.select2.amd.require` (`select2/defaults`, `select2/dropdown/search`). `[jquery-cropper.min.js:10]` requires both `jQuery` and `Cropper`. `[jquery.ui.touch-punch.min.js:41-43]` exits early unless `(($.touch || $.mspointer) && $.ui.mouse)` is truthy. `[epub.min.js:1]` requires `JSZip`.
- **Conflict and duplicate-init guards**: `[pagination.js:24-26]` throws if `$.fn.pagination` already exists, requires `options` to be a plain object with a `dataSource` (`[pagination.js:988]`, `[pagination.js:1183-1185]`), requires `totalNumber` or `totalNumberLocator` for string URLs (`[pagination.js:1187-1198]`), and requires `locator` for object `dataSource`s (`[pagination.js:1199-1205]`). `[toolcool-color-picker.js:87]` checks `customElements.get("toolcool-color-picker")` before calling `customElements.define`.
- **Dialog polyfill constraints**: `[dialog-polyfill.esm.js:forceRegisterDialog]` requires `element.localName === 'dialog'`; `showModal()` requires the element to be connected to the document and not `[open]`, while `close()` requires `[open]`; `[dialog-polyfill.esm.js:DialogManager.pushDialog]` caps simultaneous open modal dialogs at `74` (`(100150 - 100000) / 2 - 1`). `[dialog-polyfill.css:.poly_dialog + .backdrop]` requires `.backdrop` as an immediate sibling of `.poly_dialog`.
- **EventEmitter execution guarantees**: `[eventemitter.js:EventEmitter.prototype.emit]` and `[eventemitter.js:EventEmitter.prototype.emitAndWait]` snapshot listener arrays via `.slice()` before iteration and catch per-listener errors via `try/catch` (`emit` awaits sequentially; `emitAndWait` runs synchronously). `on` returns early if `event === undefined`.
- **Swipe detection rules**: `[swiped-events.js:handleTouchEnd]` requires `startEl === e.target`, `Math.abs(diff) > swipeThreshold`, and `timeDiff < swipeTimeout`; `[swiped-events.js:handleTouchStart]` aborts if `e.target` has `data-swipe-ignore="true"`; `[swiped-events.js:handleTouchMove]` returns early if `!xDown || !yDown`.
- **Polyfill assumptions**: `[polyfill.js:Object.hasOwn]` delegates directly to `obj.hasOwnProperty(prop)` (fails on `Object.create(null)` objects).

## Side Effects
- **Global and prototype mutations**:
  - `[polyfill.js:2-18]` conditionally defines `Object.hasOwn`, `Array.prototype.findLastIndex`, and `Array.prototype.toSorted`.
  - `[swiped-events.js:14-30]` conditionally polyfills `window.CustomEvent` and attaches `touchstart`, `touchmove`, and `touchend` listeners on `document` at load time.
  - `[dialog-polyfill.esm.js:762-856]` patches `HTMLFormElement.prototype.method`, `HTMLFormElement.prototype.submit`, and attaches `document` `click`/`submit` listeners when `window.HTMLDialogElement === undefined`.
  - `[jquery.ui.touch-punch.min.js:31-247]` mutates `$.ui.mouse.prototype`, sets `$.touch`/`$.mspointer`, binds touch listeners on widget elements, and dispatches synthetic `MouseEvents`.
  - `[select2-search-placeholder.js:5-23]` mutates Select2 `Defaults.defaults` and wraps `SearchDropdown.prototype.render`.
  - `[toolcool-color-picker.js:87]` registers 6 custom elements in `window.customElements`.
  - Vendor UMD/IIFE bundles register globals (`window.jQuery`/`$`, `jQuery.ui`, `Cropper`, `JSZip`, `ePub`, `window.toastr`) and jQuery plugins (`$.fn.pagination`, `$.pagination`, `$.fn.addHook`, `$.fn.izoomify`, `$.fn.cropper`, `$.fn.select2`, `$.cookie`, `$.transit`).
- **DOM, styling, and network mutations**:
  - `[dialog-polyfill.esm.js:dialogPolyfillInfo]` sets `role="dialog"`, overrides `show`/`showModal`/`close`/`open`/`returnValue`, inserts/removes `div.backdrop` and `div._poly_dialog_overlay`, mutates `zIndex`/`top`, and attaches `document`/`MutationObserver` listeners while modals are open.
  - `[pagination.js:76-135]`, `[pagination.js:423-540]` appends/prepends `.paginationjs` markup, stores state in `container.data('pagination')`, and issues `$.ajax` requests when `dataSource` is a URL string.
  - `[jquery.izoomify.js:66-186]` mutates target inline styles (`position`, `overflow`, `transform`, `transform-origin`), swaps `img.src`, and preloads images via `new Image()`.
  - `[eventemitter.js:132-166]` reads `localStorage.getItem('eventTracing')` during emission for debug/trace logging.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
