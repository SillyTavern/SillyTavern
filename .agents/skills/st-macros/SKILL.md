---
name: st-macros
description: Work with SillyTavern macros, the {{...}} placeholders in prompts, cards and scripts. Use when registering a macro from an extension, fixing a macro bug, passing one-off placeholders to a prompt, or touching the macro engine, autocomplete or legacy macro code. Not for Handlebars templates or STscript commands.
---

# SillyTavern macros

## Before you change the macro system

The macro system follows one plan, kept by its maintainer, and the parts depend on each other. New syntax, new flags, changes to evaluation, and new core macros need an agreed issue before any code. Describe the problem and an example of what you would like to write.

You do not need to ask for:

- a bug fix that comes with a test,
- macros registered by an extension,
- placeholders that only one prompt uses (see `dynamicMacros` below).

## How it works

Macros look a little like Handlebars, but are not. Do not assume any syntax. Check [the macro docs](https://docs.sillytavern.app/usage/core-concepts/macros/) or the parser.

- `{{name}}`, `{{name::first::second}}`. Names ignore case.
- `{{name}}text{{/name}}` passes the text as the last argument, trimmed. `{{#name}}` keeps the spaces.
- Macros inside arguments are resolved first, unless the macro sets `delayArgResolution`.
- Unknown macros stay in the text as they are.
- Of the flags the parser knows, only `/` and `#` do something. `!`, `?`, `~` and `>` are reserved.
- Handlers are **synchronous** and return a string.

| Part | File |
| --- | --- |
| Entry point | `substituteParams()` in `public/script.js` |
| Public object | `public/scripts/macros/macro-system.js`, on the context as `macros` |
| Lexer, parser, evaluation, registry | `public/scripts/macros/engine/` |
| Built-in macros | `public/scripts/macros/definitions/` |
| Old engine | `public/scripts/macros.js` |
| Autocomplete | `public/scripts/autocomplete/` |

The new engine is on by default. Users can still switch it off (`power_user.experimental_macro_engine`), so the old one has to keep working. It gets no new features.

## Register a macro in an extension

```js
const { macros } = SillyTavern.getContext();

macros.register('moonPhase', {
    category: macros.category.TIME,
    description: 'The phase of the moon on a date. Uses today if no date is given.',
    returns: 'The name of the phase.',
    unnamedArgs: [
        { name: 'date', optional: true, type: macros.valueType.STRING, description: 'A date like 2026-01-31.' },
    ],
    exampleUsage: ['{{moonPhase}}', '{{moonPhase::2026-01-31}}'],
    handler: ({ unnamedArgs: [date] }) => getMoonPhase(date),
});
```

Fill in the description, arguments and examples. They feed the autocomplete and the macro browser, and they check the arguments.

If the value needs a request or other slow work, do that earlier, for example on an event, and let the handler return what you stored.

## Pick the right tool

| You want | Use |
| --- | --- |
| A value users can put anywhere | `macros.register()` |
| A placeholder for one prompt template only | `substituteParams(text, { dynamicMacros: { topic: 'cats' } })` |
| Another name for a macro | `aliases`, or `macros.registerAlias()` |
| Additional values in the macro environment | a provider on `macros.envBuilder` |
| An action that changes something | a slash command, not a macro |

Macros run often: in prompts, previews and token counts. Apart from the variable macros, a macro must not change state.

## Fixing a bug in core

1. Reproduce it in a test first. `tests/frontend/Macro*.e2e.js` has one file for each part.
2. Find the right layer: reading the text, parsing, evaluation, or one macro's definition. Do not fix syntax problems with a regular expression around the engine.
3. Check nested macros, macros inside scoped text, and text that contains `{{` without being a macro.
4. Check the old engine when the bug is in `substituteParams()` or in a macro both have. Run `MacrosParser.e2e.js`.
5. Keep the results of existing macros exactly the same. Countless cards and presets use them.
