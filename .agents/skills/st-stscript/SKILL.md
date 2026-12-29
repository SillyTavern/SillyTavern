---
name: st-stscript
description: Add or change SillyTavern slash commands, or work on STscript syntax, pipes, closures, variables, autocomplete and Quick Replies. Use when registering a command in core or an extension, changing what a command returns, or fixing the script parser. Not for macros.
---

# Slash commands and STscript

Slash commands are more than chat shortcuts. Together with the events they are the public API of SillyTavern. People build whole applications with them in Quick Replies, so what a command accepts and returns is a contract.

Docs: [STscript reference](https://docs.sillytavern.app/usage/st-script/) and [Registering slash commands](https://docs.sillytavern.app/for-contributors/writing-extensions/#registering-slash-commands-new-way).

| Part | File, in `public/scripts/` |
| --- | --- |
| Most core commands | `slash-commands.js` |
| Parser, closures, scopes | `slash-commands/SlashCommandParser.js`, `SlashCommandClosure.js`, `SlashCommandScope.js` |
| Arguments and value lists | `slash-commands/SlashCommandArgument.js`, `SlashCommandCommonEnumsProvider.js` |
| The `return=` argument | `slash-commands/SlashCommandReturnHelper.js` |
| Variables and flow commands | `variables.js` |
| Quick Replies | `extensions/quick-reply/` |

Commands of a feature are often registered in the module of that feature. Search for `name: '<command>'`.

## Add a command

```js
SlashCommandParser.addCommandObject(SlashCommand.fromProps({
    name: 'note-color',
    callback: async ({ quiet }, color) => {
        const value = String(color ?? '').trim();
        if (!value) return getNoteColor();
        if (!isValidColor(value)) {
            toastr.warning(t`Not a valid color: ${value}`);
            return '';
        }
        await setNoteColor(value);
        if (!isTrueBoolean(String(quiet ?? ''))) toastr.success(t`Color changed.`);
        return value;
    },
    returns: t`the current color`,
    namedArgumentList: [
        SlashCommandNamedArgument.fromProps({
            name: 'quiet',
            description: t`do not show a message`,
            typeList: [ARGUMENT_TYPE.BOOLEAN],
            defaultValue: 'false',
            enumList: commonEnumProviders.boolean('trueFalse')(),
        }),
    ],
    unnamedArgumentList: [
        SlashCommandArgument.fromProps({ description: t`the new color`, typeList: [ARGUMENT_TYPE.STRING] }),
    ],
    helpString: `<div>${t`Sets the color of the note, or gets it if no color is given.`}</div>`,
}));
```

## Rules

- **Return a string.** The default is the empty string `''`. The only other valid result is a closure, for commands that are made to pass one on, like `/pass`. Never return `undefined`, `null`, a number, `false` or an object. Booleans are the strings `'true'` and `'false'`. Lists and objects are JSON text.
- **A failed or cancelled command also returns `''`**, unless its help says otherwise. The return value goes into the pipe, and the next command uses it.
- Arguments arrive as strings, or as closures. Convert them with `isTrueBoolean()`, `isFalseBoolean()` or `Number()`, and check the result. The declared types only help the autocomplete. They do not validate.
- Named argument names may use letters, digits and `_`. **No hyphens.** Command names may have hyphens.
- Commands read their settings and state when they run, not when they are registered.
- Return only after the work is done, so the next command sees the result. `await` it.
- Do not open a popup in a command that scripts use, unless the command is made for that. It stops the script.
- Offer a getter and a setter in one command: without a value it returns the current one.
- If a command can output in several ways, use `slashCommandReturnHelper` instead of inventing it again.
- Prefer a new optional argument to a new command. Search for a similar command first.
- **Help and argument descriptions are visible text.** Read [st-ui-text](../st-ui-text/SKILL.md) before you write them.

## Keep scripts working

- Never change the meaning, default or return value of an existing command or argument. Add an argument for the new behaviour.
- Renamed commands keep the old name in `aliases`.
- Registering a name that exists replaces the old command, with only a warning in the console. Extensions should use their own prefix.

## Syntax

`/command name=value the rest is one value | /next {{pipe}}`

- Named arguments come first. After the unnamed text has started, `a=b` is ordinary text.
- `|` passes the result on. A command without its own value receives it. `||` prevents that.
- `{: ... :}` is a closure. `/let` and `/var` are scoped variables. `/setvar` belongs to the chat, `/setglobalvar` to the user.
- A literal `|` has to be escaped as `\|`.

Changes to the parser can break every script. Do not start them without an issue, and test nested closures, quotes, escapes, pipes and comments.

## Check

- Run it alone, in a pipe, inside a closure and from a Quick Reply: `/note-color red | /echo {{pipe}}`.
- Run it with nothing, with nonsense, and with no chat open.
- `/help slash` shows a complete entry, and the autocomplete suggests the values.
- Update `For_Contributors/st-script.md` in the docs if the command is described there.
