---
name: st-documentation
description: Update the SillyTavern documentation site (the SillyTavern-Docs repository) for a changed or new feature, setting, command, macro, config option or extension API. Use when a code change alters documented behaviour, or when asked to write docs. Not for code comments or the README.
---

# SillyTavern documentation

The site [docs.sillytavern.app](https://docs.sillytavern.app/) is built from [SillyTavern-Docs](https://github.com/SillyTavern/SillyTavern-Docs) with Retype. It is a separate repository, so docs are a separate pull request. Its target branch is `main`.

## When docs are needed

- **Required:** something the docs already describe has changed. Search the docs for the old name, label, command, option and default value.
- **Expected:** a big feature or change.
- **Recommended:** smaller additions people will not find alone. Leave it out if it does not help anyone, and mention that in the code pull request.

Merging to `main` publishes the page. If it describes something that is only on `staging`, name the version it needs, and link both pull requests to each other so they can be merged in the right order.

## From the code to the docs

1. Find the docs repository. Look for a `SillyTavern-Docs` folder next to the SillyTavern folder. If there is none, read the pages on GitHub, or ask before you clone it.
2. Read its own `README.md`, and `AGENTS.md` if it has one. Its rules apply there, not the ones from this repository.
3. Work on a new branch from its current `main`. Do not put docs files into the SillyTavern repository.
4. Open the docs pull request only if the person you work for wants it. Then link both pull requests.
5. If you cannot change the docs, **say so**: name the page, the section and the text that has to change, and write in the code pull request that the docs update is still open.

## Where it goes

Extend an existing page if one fits. Add a new page only for a subject of its own, and suggest it to the maintainers first.

| Subject | Page |
| --- | --- |
| Extension API, context functions, events, hooks | `For_Contributors/Writing-Extensions.md` |
| STscript and commands | `For_Contributors/st-script.md`, `Usage/Chatting/slashcommands.md` |
| Macros | `Usage/macros.md` |
| World Info | `Usage/worldinfo.md` |
| Prompt Manager, context template, instruct mode, reasoning | `Usage/Prompts/` |
| API connections and Connection Profiles | `Usage/API_Connections/` |
| User settings and appearance | `Usage/User_Settings/` |
| `config.yaml`, remote access, users | `Administration/` |
| Built-in and official extensions | `extensions/` |
| Server plugins, function tools, providers, translation | `For_Contributors/` |

## How to write it

1. Check the behaviour in the code and in the running app. Copy labels, defaults and argument names from there. Do not write from memory or from the pull request description.
2. Read the whole page, then put the new part where a reader would look for it.
3. Say what it does for the user, where to find it, and what to watch out for. Use the exact labels from the interface, such as **User Settings**.
4. Keep it short and plain. No marketing, no history of how it used to work, no implementation details on user pages.
5. Use the style of the page: ATX headings, fenced code with a language, relative links between pages, and Retype callouts:

```md
!!!warning
This deletes the chat.
!!!
```

Keep headings and file names stable. Other pages and posts link to them. If a heading has to change, search for links to it.

## Check

- Every link, command and code example works. Run the examples.
- Nothing describes a plan as if it already exists.
- No real names, chats, keys or private addresses in examples and screenshots.
- If Retype is installed, `retype start` shows a preview. If it is not, say that you did not render the page.

## Example

A pull request changes the default of a World Info option from 2 to 4. Search `Usage/worldinfo.md` for the option's label, update the default there, search the other pages for the same label, and link the docs pull request in the code pull request. No new section is needed.
