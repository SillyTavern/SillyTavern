# Extensions guide

For the built-in extensions in this folder, and for your own extension in `third-party/`. Read the [root guide](../../../AGENTS.md) and the [frontend guide](../../AGENTS.md) first. How to write an extension is in [st-writing-extensions](../../../.agents/skills/st-writing-extensions/SKILL.md).

First find out which kind you are working on:

| | Built-in extension | Your own extension |
| --- | --- | --- |
| Where | `public/scripts/extensions/<name>/` | `third-party/<name>/`, or `data/<user>/extensions/<name>/`. Its own Git repository |
| Part of this repository | Yes | **No.** The folder is ignored by Git. Never force-add it. |
| Pull request goes to | SillyTavern, `staging` | That extension's repository |
| May import core modules | Yes, it ships together with them | Better not. Use `SillyTavern.getContext()` |
| `AGENTS.md` at the repository root | Applies in full | Code and safety advice applies. Size limits, branches and reviews are up to its owner |

Extensions by the SillyTavern team that live in their own repositories are looked after by the maintainers.

## Built-in extensions

- They are part of core changes. If you change a function, event, selector or setting in core, search this folder and fix what depends on it in the same pull request.
- They are also used by others: slash commands, settings, events and exported functions of `regex`, `quick-reply`, `vectors`, `tts`, `stable-diffusion` and the rest must stay compatible.
- New built-in extensions are rare. Start as your own extension.
- Give each a `manifest.json` with an `activate` hook and do the setup there. Put markup in `.html` templates and styles in `style.css`.
- `regex` changes displayed text and prompts for a very large number of users. Keep results and order identical, and test with many scripts at once.
- Settings that others may have saved need the same care as core settings: read old shapes and keep unknown fields.

## Your own extension

- Do not edit core files to make an extension work. That change is gone on the next update. If something is missing, propose an event or a context function for core. Such pull requests are welcome.
- Keep everything under one unique name: settings key, CSS classes, HTML ids, events and commands.
- `extensionSettings` is for small settings only. Put large data into files.
- Clean up after yourself with the `disable`, `delete` and `clean` hooks.
- When it is ready for others, it can be submitted to the [official extension list](https://github.com/SillyTavern/SillyTavern-Content#extension-submissions).
