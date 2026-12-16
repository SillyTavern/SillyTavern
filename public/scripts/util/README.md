# Util (`public/scripts/util`)

## Overview
Provides standalone browser-side utility primitives shared across SillyTavern client modules, covering abort reason representation, account-scoped key-value persistence with legacy `localStorage` migration, drop-if-busy async mutual exclusion, deep-cloning map storage, Oklch-based theme palette extraction and generation, a Showdown HTML-span unhashing patch, and word/segment-level DOM fade-in rendering for streamed messages.

## Interface
- `[AbortReason.js:AbortReason]`: Exported class wrapping a `reason` string and returning it directly from `toString()`.
- `[AccountStorage.js:accountStorage]`: Exported singleton instance exposing `init(state)`, `getItem(key)`, `setItem(key, value)`, `removeItem(key)`, and `getState()`.
- `[SimpleMutex.js:SimpleMutex]`: Exported class exposing `isBusy`, `callback`, and `async update(...args)` to guard async execution without queuing.
- `[StructuredCloneMap.js:StructuredCloneMap]`: Exported `Map` subclass with `constructor({ cloneOnGet, cloneOnSet } = { cloneOnGet: true, cloneOnSet: true })` and overridden `get(key)` / `set(key, value)` methods.
- `[ThemeGenerator.js:extractDominantColor]`: Exported function `extractDominantColor(imgEl)` returning `{ r, g, b }`.
- `[ThemeGenerator.js:generateThemePalette]`: Exported function `generateThemePalette(dominantRgb)` returning a partial theme color/blur/border/shadow configuration object.
- `[ThemeGenerator.js:deriveBackgroundName]`: Exported function `deriveBackgroundName(bgUrl)` returning a human-readable theme name string.
- `[showdown-patch.js:addShowdownPatch]`: Exported function `addShowdownPatch(showdown)` registering a patched `unhashHTMLSpans` subParser on a Showdown instance.
- `[stream-fadein.js:isSegmenterSupported]`: Exported function checking `typeof Intl.Segmenter === 'function'`.
- `[stream-fadein.js:segmentTextInElement]`: Exported function `segmentTextInElement(htmlElement, htmlContent, granularity = 'word')` wrapping non-code text nodes in `<span class="text_segment">` elements.
- `[stream-fadein.js:applyStreamFadeIn]`: Exported function `applyStreamFadeIn(messageTextElement, htmlContent)` reconciling segmented HTML into a live message element via `morphdom`.

## Invariants
- `[AccountStorage.js:AccountStorage.init]`: Merges `state` only when truthy and `typeof state === 'object'`; runs legacy `localStorage` migration only when `Object.hasOwn(this.#state, '__migrated')` is false, migrating only keys matching `MIGRATABLE_KEYS` before setting `this.#state['__migrated'] = '1'` and `#ready = true`.
- `[AccountStorage.js:AccountStorage.getItem]`, `[AccountStorage.js:AccountStorage.setItem]`, `[AccountStorage.js:AccountStorage.removeItem]`: Warn when `#ready` is false; `setItem` coerces values with `String(value)` and no-ops if unchanged; `removeItem` no-ops if the key is absent; `getState()` returns `structuredClone(this.#state)`.
- `[SimpleMutex.js:SimpleMutex.update]`: Drops concurrent calls while `this.isBusy` is truthy (no queuing) and always resets `this.isBusy = false` in a `finally` block.
- `[StructuredCloneMap.js:StructuredCloneMap.constructor]`: Defaults options to `{ cloneOnGet: true, cloneOnSet: true }` only when the argument is omitted; partial option objects leave omitted flags undefined (falsy). Stored values must be structured-cloneable whenever cloning is enabled.
- `[ThemeGenerator.js:extractDominantColor]`: Scales image sampling to max 150px, samples every 4th pixel, ignores pixels with alpha < 128, caps boosted Oklch chroma at 0.35, and falls back to `{ r: 128, g: 128, b: 128 }` when 2D context creation fails, `getImageData` throws, or zero opaque pixels remain.
- `[ThemeGenerator.js:generateThemePalette]`: Enforces a minimum contrast ratio of `3.5` between text colors and `blurTintRgb` via up to 50 lightness adjustment steps (`+/-0.02`, clamped to `[0, 1]`).
- `[ThemeGenerator.js:deriveBackgroundName]`: Strips directory prefix, query string, URL encoding, and file extension, collapses `[_-]+` to spaces, truncates to 32 characters, and falls back to `'Background'` if empty.
- `[showdown-patch.js:addShowdownPatch]`: Limits nested `¨C(\d+)C` span unhash passes to 10,000 iterations per span and dispatches `unhashHTMLSpans.before` and `unhashHTMLSpans.after` converter hooks.
- `[stream-fadein.js:segmentTextInElement]`: Unconditionally assigns `htmlElement.innerHTML = htmlContent` before checking `isSegmenterSupported()`, uses locale `'en-US'`, and skips whitespace-only text nodes and descendants of `pre, code`.

## Side Effects
- `[AccountStorage.js:accountStorage]`: Maintains mutable module-singleton `#state` and `#ready`; reads and removes matching keys from `globalThis.localStorage` during one-time migration; invokes `saveSettingsDebounced()` on migration, `setItem`, and `removeItem`; logs warnings via `console.warn` before initialization.
- `[SimpleMutex.js:SimpleMutex.update]`: Mutates `this.isBusy` and invokes `this.callback(...args)`.
- `[StructuredCloneMap.js:StructuredCloneMap.set]`: Mutates internal `Map` entries.
- `[ThemeGenerator.js:extractDominantColor]`: Allocates an offscreen `<canvas>` element via `document.createElement('canvas')` and invokes `drawImage` / `getImageData` on `imgEl`.
- `[showdown-patch.js:addShowdownPatch]`: Mutates the passed `showdown` instance by overwriting its `unhashHTMLSpans` subParser, invokes `globals.converter._dispatch`, reads static `RegExp.$1`, and logs via `console.error` if the 10,000-iteration guard triggers.
- `[stream-fadein.js:segmentTextInElement]`, `[stream-fadein.js:applyStreamFadeIn]`: Parses `htmlContent` via `innerHTML`, traverses and replaces DOM text nodes via `document.createTreeWalker` and `DocumentFragment`, and mutates the live `messageTextElement` subtree via `morphdom`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
