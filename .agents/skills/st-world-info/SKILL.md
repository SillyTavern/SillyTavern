---
name: st-world-info
description: Change or debug SillyTavern World Info, also called lorebooks. Use for entry activation, keys, scan depth, recursion, budget, inclusion groups, timed effects, insertion positions, outlets, entry fields, import and export, embedded character books, or the World Info editor. Not for writing lore content.
---

# World Info

The name suggests lore. In practice World Info is a general system of **conditional prompt pieces**, and that is by design. People build memory, state machines, style switches and whole prompt frameworks with it. Do not add limits or automatic behaviour that assume an entry is a piece of lore.

A book is only a named group of entries. Every setting belongs to an entry, or to World Info as a whole. There are no settings shared by a book.

Docs: [World Info](https://docs.sillytavern.app/usage/core-concepts/worldinfo/).

## Where things are

In `public/scripts/world-info.js`, unless noted:

| Part | Look for |
| --- | --- |
| Called by generation | `getWorldInfoPrompt()`, from `Generate()` in `public/script.js` |
| Activation | `checkWorldInfo()` |
| Text that is scanned | class `WorldInfoBuffer` |
| Sticky, cooldown, delay | class `WorldInfoTimedEffects` |
| Which books are active, and their order | `getSortedEntries()` |
| Inclusion groups | `filterByInclusionGroups()` |
| Entry fields and defaults | `newWorldInfoEntryDefinition` |
| Embedded books | `convertCharacterBook()`, `originalWIDataKeyMap`, and `convertWorldInfoToCharacterBook()` in `src/endpoints/characters.js` |
| Character filter | `world-info-character-filter.js` |
| Loading and saving | `loadWorldInfo()`, `saveWorldInfo()`, `src/endpoints/worldinfo.js` |
| Activation by similarity | `extensions/vectors/index.js` |
| Activation by a condition in plain language | `ConditionChecks` in `extensions/decision-models/conditions.js`, settings and report in `world-info.js` next to it. Entries without a condition: `entry-text.js` |

## How an entry gets into the prompt

1. Entries are collected from chat, persona, character and global books.
2. The scan looks at recent messages, plus extra sources the entry allows and extension prompts with `scan` on.
3. An entry has to pass its filters: disabled, generation type, character filter, delay, cooldown, recursion flags. Then it needs a reason to activate: a key match, constant, a sticky effect that is still active, a decorator, a condition that a decision model finds to be met, or an extension that forces it. From those entries, inclusion groups pick their winners **first**. Only then come the probability roll and the token budget. Sticky entries are not rolled again.
4. Activated entries can activate more through recursion. Minimum activations makes the scan look further back.
5. Each entry goes to its position: before or after the character, examples, author's note, in the chat at a depth, or an outlet.

The positions are separate. Check the one you change in Chat Completion and in Text Completion, because they build the prompt differently.

Changing the order of these steps changes existing setups. Treat it as a breaking change.

## Thousands of entries

Real users have books with thousands of entries and several books active at once.

- Test with at least 2,000 entries, both a generation and the editor.
- Conditions are collected in the loop and asked together after it. A condition never adds a request of its own.
- Inside the scan loop, do nothing per entry that awaits, reads the DOM, counts tokens or compiles a regular expression, unless the existing code already does it at that place.
- The editor shows pages. Do not render or bind all entries.
- `loadWorldInfo()` returns a copy, and copying a large book takes time. Load once and pass it on.
- After `saveWorldInfo(name, data)`, do not change `data` any more. The cache keeps that same object.

## Add or change an entry field

The field has to survive every way an entry travels:

- [ ] `newWorldInfoEntryDefinition`, with a default that keeps old entries working. This also gives `/getentryfield` and `/setentryfield` the field
- [ ] the entry form in `public/index.html`, and its handler in `world-info.js`
- [ ] `setWIOriginalDataValue()` in that handler, and `originalWIDataKeyMap`, so embedded books keep it
- [ ] `convertCharacterBook()` when reading a card
- [ ] `convertWorldInfoToCharacterBook()` on the server when writing a card
- [ ] the converters for Agnai, Risu and Novel books in `world-info.js`
- [ ] activation, if the field changes it
- [ ] translation, and the docs

Entries without the field must behave exactly as before. Keep fields you do not know.

## Extensions

Extensions can take part through `WORLDINFO_ENTRIES_LOADED`, `WORLDINFO_SCAN_DONE`, `WORLDINFO_FORCE_ACTIVATE` and `WORLD_INFO_ACTIVATED`. Keep those events, their order and their payloads. Prefer a better event to a new special case in the scan.

## Check

- Write a browser test for activation. `tests/frontend/WorldInfoActivationOrder.e2e.js` shows how to feed entries through the events.
- Export and import a book, and a card with an embedded book, and compare the entries.
- Test solo and group chats, and a dry run: it must not use up timed effects, and must not ask a decision model.
- Measure a change of the scan: `tests/benchmarks/decisions/scan.js` compares two versions of `world-info.js`.
