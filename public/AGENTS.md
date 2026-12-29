# Frontend guide

For everything the browser runs. Read the [root guide](../AGENTS.md) first. Built-in extensions have [their own guide](scripts/extensions/AGENTS.md).

The frontend is plain ES modules with jQuery. There is no framework and no build step for our own code. Do not add one.

## Where things are

| Area | Files |
| --- | --- |
| App core: chat array, message rendering, `Generate()`, saving | `script.js` |
| Chat Completion settings and requests | `scripts/openai.js` |
| Text Completion settings and requests | `scripts/textgen-settings.js` |
| User settings | `scripts/power-user.js` |
| Groups, World Info, personas, tags | `scripts/group-chats.js`, `scripts/world-info.js`, `scripts/personas.js`, `scripts/tags.js` |
| Public extension API | `scripts/st-context.js` |
| Events | `scripts/events.js` |
| Helpers | `scripts/utils.js`, `scripts/popup.js`, `scripts/action-loader.js`, `scripts/templates.js` |
| Markup, styles, templates, translations | `index.html`, `style.css`, `css/`, `scripts/templates/`, `locales/` |
| Third-party libraries | `lib.js`, `lib/` (do not edit `lib/`) |

`script.js`, `scripts/openai.js` and `index.html` are huge. Search for the function you need and read around it. New, self-contained code belongs in its own module under `scripts/`, not at the end of `script.js`.

## Where things are saved

Pick the place by asking who owns the data. The wrong place is hard to undo, because people already have files with it.

| Data belongs to | Put it in | Saved by |
| --- | --- | --- |
| The user, as a preference | `power_user` or the settings object of that feature | `saveSettingsDebounced()` |
| An extension | `extension_settings.<name>` | `saveSettingsDebounced()` |
| Small interface state, such as a sort order | `accountStorage` (not `localStorage`) | saves itself |
| An API preset | the preset's own fields, or its extension fields through the preset manager | the preset |
| A character, and should travel with the card | `data.extensions.<name>` | `writeExtensionField()` |
| One chat | `chat_metadata` | `saveMetadataDebounced()` |
| One message, or one swipe of it | `message.extra` | `saveChatConditional()` |
| Anything large | a file, through `/api/files/upload` | the upload |

All settings are one `settings.json`. It is loaded at start and sent to the server **in full on every save**. Large values slow down every change of any setting, so keep it small.

Many defaults exist twice: in the code, and in `default/content/settings.json`, which new installs start with. Change both. People who already have the setting saved keep their value.

### Messages and swipes

A message shows one swipe at a time. The visible swipe exists twice: on the message itself (`mes`, `extra`, `send_date`, `gen_started`, `gen_finished`) and in `swipes[swipe_id]` with `swipe_info[swipe_id]`. If you change one and not the other, the change is lost on the next swipe.

- Changed the message? Call `syncMesToSwipe(messageId)` before saving. Changed the swipe data? Call `syncSwipeToMes(messageId)`. Without an id, both use the last message.
- `ensureSwipes()` creates missing swipe data. Old chats, user messages and small system messages may have none.
- Data about the generated text belongs in `extra`, so each swipe keeps its own.
- `is_system` means **hidden from the prompt**. It does not mean the system role.
- After changing a message, update the display with `updateMessageBlock()` and emit the matching event.

`chat_metadata` is replaced when the chat changes, so do not keep a reference to it. `this_chid` (`characterId` in the context) is a position in the `characters` array, not a stable id, and it is `undefined` in group chats. Use the character's `avatar` as the identifier.

## `Generate()`

`Generate()` in `script.js` is more than 1300 lines and runs every kind of generation for every API. It is fragile. Read [st-generation](../.agents/skills/st-generation/SKILL.md) before touching it, keep your change as small as you can, and prefer an existing event or a separate function that it calls.

## Events

- Use `eventSource.on(event_types.NAME, handler)`. Check the place that emits the event for its real arguments.
- If no event fits, add one to `scripts/events.js`: past tense for something that happened, a JSDoc line for the payload, an object as the payload if it may grow. Emit it once, after the state has changed, on every path that causes it.
- `emit` waits for its listeners. Slow work in a listener blocks the app.

## Interface

- Build markup in `index.html`, in a template in `scripts/templates/`, or with DOM methods. Avoid long HTML strings.
- **Never put user, character or model text into HTML unescaped.** Use `textContent` or jQuery `.text()`. If it has to be HTML, run it through `DOMPurify.sanitize()`. Character cards and chats come from strangers.
- Styles go into CSS, not into JavaScript. Use the theme variables (`--SmartTheme...`, `--mainFontSize`), so themes keep working. Reuse classes such as `menu_button`, `text_pole`, `checkbox_label` and `inline-drawer`.
- Check it on a narrow screen. Mobile rules are in `css/mobile-styles.css`.
- Use a `toastr` message to inform. Use a popup only when the user has to decide something: `Popup.show.confirm()`, `Popup.show.input()` or `new Popup()`. `callPopup` is deprecated.
- Read `scripts/popup.js` before adding buttons, inputs or close handling to a popup. It already supports them.

### Keyboard support

Clickable elements that are not real buttons or links must work with Tab and Enter. `scripts/keyboard.js` does this for you: add the class `interactable` to the element, or use a class it already knows, such as `menu_button`. Use `not_focusable` and `disabled` to switch it off. Give icon-only controls a `title`. Full accessibility is not promised, but do not make it worse.

### Visible text

**Read [st-ui-text](../.agents/skills/st-ui-text/SKILL.md) before you write any text a user can see**, even a single tooltip. The interface is neutral and concise. Text that AI models write by default is neither, and it is the first thing people notice.

Say what the control does in one sentence, then stop. Do not say what it does not do, do not reassure, and do not explain how it works inside. Keep warnings about lost data, cost, privacy and security.

### Translation

Every new text a user can see must be translatable.

- HTML: `<span data-i18n="Save">Save</span>`, or for attributes `data-i18n="[title]Save the preset" title="Save the preset"`.
- JavaScript: ``t`Deleted ${count} messages` `` from `scripts/i18n.js`. Keep a sentence in one string. Do not glue translated pieces together.
- Write the text in English. Adding the strings to `locales/*.json` is welcome but not required. Do not machine-translate languages nobody involved can read.

## Settings and toggles

Before you add a toggle, ask whether a good default, or a slash command for the few who need it, would do. If it is still needed, finish all of it: default value, saving, loading, old settings without it, updating the control when a preset or profile changes it, translation, documentation, and every path in [Where else does this happen?](../AGENTS.md#where-else-does-this-happen).

## Feature checklist

A new feature in the interface should also answer:

- Can STscript do it? See [st-stscript](../.agents/skills/st-stscript/SKILL.md).
- Would a macro be useful for its state? Ask about it in the issue; see [st-macros](../.agents/skills/st-macros/SKILL.md).
- Does an extension need an event or a context function?

New context functions go into a named group, like `chatInput` or `swipe` in `scripts/st-context.js`, and not directly onto the context. Export only what others need. Once it is in, it stays.

## Speed

Chats have thousands of messages, World Info books thousands of entries, and users run hundreds of regex scripts. Do not add work for every message, entry or streamed token without testing it at that size. Avoid repeated DOM queries and forced layout in loops, and use the debounced save functions.

Regex scripts run through `getRegexedString()` in `scripts/extensions/regex/engine.js`, at display, in prompts, on edits, on World Info and on reasoning. Changing when it runs, its order, or its input breaks setups people have built over years. Treat that as a breaking change.

## Code Review Rules

- When message or swipe data changes, check both representations and persistence in [Messages and swipes](#messages-and-swipes). Flag a concrete path that loses an edit or associates it with the wrong swipe; use the existing synchronization helpers.
- When a setting changes, check its correct ownership, old saved values, defaults, saving/loading and any relevant preset or profile switching. Do not demand a new toggle when a feature works with the existing default or a command.
- For changes to UI controls or text, flag concrete loss of functionality on touch/narrow screens, keyboard access, translation, or existing themes. Point to existing control, CSS and localization patterns or [st-ui-text](../.agents/skills/st-ui-text/SKILL.md) as appropriate. Do not demand subjective redesigns or comment on every wording preference.
- In hot paths, flag newly introduced per-message, per-World-Info-entry or per-streamed-token work with a realistic consequence at supported sizes. Preserve existing regex order and behavior; avoid speculative performance claims.
