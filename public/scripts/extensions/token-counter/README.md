# Token Counter Extension

## Overview
SillyTavern extension (`Token Counter`, `loading_order: 15`) that provides an interactive modal for inspecting live tokenization (token count, token IDs, and color-coded BPE/SentencePiece chunks) and a `/count` slash command for counting tokens across the active chat. Activated via `[manifest.json:hooks]` (`activate: "init"`).

## Interface
- `[index.js:init]` - Extension activation entry point (wired by `[manifest.json:hooks]`). Injects `#token_counter` into `#token_counter_wand_container`, binds click handling to `[index.js:doTokenCounter]`, and registers the `/count` slash command.
- `[index.js:doTokenCounter]` - Opens the `[window.html]` popup populated with `{{tokenizerName}}` and wires debounced input counting.
- `[index.js:drawChunks]` - Renders decoded token spans into `#tokenized_chunks_display` using `pastelRainbow`.
- `[index.js:doCount]` - Sums token counts over non-system chat messages in `context.chat` and returns the numeric total.
- Slash command `/count` (registered in `[index.js:init]`) - Returns `String(await doCount())` for the current chat.
- UI template `[window.html]` and styles `[style.css]` (`#token_counter_textarea`, `#token_counter_result`, `#tokenized_chunks_display`, `#token_counter_ids`).

## Invariants
- `[index.js:doTokenCounter]`: Debounces `#token_counter_textarea` input with `debounce_timeout.relaxed` and selects `tokenizers.OPENAI` when `main_api == 'openai'`, otherwise `tokenizerId` from `getFriendlyTokenizerName(main_api)`.
- `[index.js:doTokenCounter]`: Displays token IDs and calls `[index.js:drawChunks]` only when `Array.isArray(ids) && ids.length > 0` (and `Object.hasOwnProperty.call(ids, 'chunks')` for chunk rendering); otherwise falls back to `getTokenCountAsync(text)` and writes the placeholder character to `#token_counter_ids` and `#tokenized_chunks_display`.
- `[index.js:doTokenCounter]`: Calls `resetScrollHeight` on `#token_counter_textarea` and `#token_counter_ids` only when `!CSS.supports('field-sizing', 'content')`.
- `[index.js:drawChunks]`: Normalizes leading space markers (`/[▁Ġ]/g`), decodes `<0xHEX>` byte tokens via `String.fromCodePoint`, converts `'\n'` tokens to `<br>`, and escapes chunk text with jQuery `.text(chunk)` to prevent HTML injection.
- `[index.js:doCount]`: Excludes messages where `!x.mes || x.is_system` before joining with `' '` and counting via `getTokenCountAsync`.

## Side Effects
- `[index.js:init]`: Appends `#token_counter` button HTML to `#token_counter_wand_container` and registers `/count` in `SlashCommandParser`.
- `[index.js:doTokenCounter]`: Loads `window.html` via `renderExtensionTemplateAsync`, opens a wide scrollable `callGenericPopup` modal, and mutates `#token_counter_ids`, `#token_counter_result`, `#tokenized_chunks_display`, and textarea heights.
- `[index.js:doCount]`: Logs `console.debug('All messages:', allMessages)` and triggers `toastr.success`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
