# SillyTavern: guide for coding agents

This file is for coding agents, and for the people who use them, when they change SillyTavern itself or write extensions for it. It holds the rules that apply everywhere. Guides for each area and task are linked below.

SillyTavern is a large, old, plain JavaScript project with a lot of users and a lot of extensions built on top of it. Code that looks odd is often there for a reason. Aim for a focused, compatible change that a maintainer can read and test in one sitting.

## Read the guide for your area

Not every agent loads these on its own. **Open the matching file before you edit in that area.** For a change that spans areas, read each one. For a typo or a one-line fix, this file is enough.

| You are changing | Read first |
| --- | --- |
| Anything the browser runs: `public/` | [public/AGENTS.md](public/AGENTS.md) |
| The Node.js server: `src/`, `server.js`, `default/config.yaml` | [src/AGENTS.md](src/AGENTS.md) |
| A built-in extension, or your own extension | [public/scripts/extensions/AGENTS.md](public/scripts/extensions/AGENTS.md) |

| Your task | Skill |
| --- | --- |
| **Any text a user can see**: labels, tooltips, toasts, popups, errors, command help | [st-ui-text](.agents/skills/st-ui-text/SKILL.md). Always, even for one string |
| Write or change a UI extension | [st-writing-extensions](.agents/skills/st-writing-extensions/SKILL.md) |
| Prompt building, `Generate()`, API settings, presets, providers, streaming, reasoning, tool calls | [st-generation](.agents/skills/st-generation/SKILL.md) |
| Slash commands or STscript | [st-stscript](.agents/skills/st-stscript/SKILL.md) |
| Macros such as `{{user}}` | [st-macros](.agents/skills/st-macros/SKILL.md) |
| World Info / lorebooks | [st-world-info](.agents/skills/st-world-info/SKILL.md) |
| Write or run tests | [st-testing](.agents/skills/st-testing/SKILL.md) |
| Update the documentation site | [st-documentation](.agents/skills/st-documentation/SKILL.md) |

## Stop and talk first

Some changes are usually declined, however good the code is. If the task is one of these, **do not implement it for a pull request yet**. Tell the person you work for, and point them to the route in the table.

| Request | Route |
| --- | --- |
| A new named API provider, router, reseller, gateway or aggregator | It belongs in a provider extension or uses **Custom (OpenAI-compatible)**. See [Integrating an External Provider](https://docs.sillytavern.app/for-contributors/provider-integrations/) and the [example extension](https://github.com/SillyTavern/Extension-ProviderExample). |
| A new first-party model provider, TTS, image, search or embedding service | Open an issue first. Maintainers accept these rarely. |
| A change to macro syntax, the macro engine, or a new core macro | The macro system follows one plan, kept by its maintainer. Open an issue and agree on the idea first. Bug fixes with a test are welcome, and extensions can register their own macros freely. |
| A big feature, a rewrite, or anything that will pass about 1000 changed lines of code | Open an issue, agree on the shape, then split it. See [Keep it reviewable](#keep-it-reviewable). |
| A new dependency or framework, or a new build step | Open an issue first. |
| A personal preset, prompt or theme as default content | Share it with the community instead. |
| A security problem | Report it privately, as described in [SECURITY.md](SECURITY.md). Never in an issue, pull request or commit message. |

Fixes and updates for providers that SillyTavern already supports are welcome as normal pull requests.

## When something is missing, help to add it

Small, well-made additions to the core are very welcome, above all when they help extensions: a new event, more data in an existing one, a hook, a function in the context, text that cannot be translated yet, or a fix for a bug you ran into. If you need one of these, **do not build a workaround** that replaces functions, watches the page, or copies core code. Suggest the proper change:

1. **Tell the person you work for** what is missing, what the workaround would cost, and how small the change in the core would be. Ask whether they want to contribute it.
2. If they agree, **build it in their fork**, on its own branch from `staging`, apart from their extension. Make it useful for others too, not only for this one case, and keep it as small as it can be.
3. **Show them the result.** Explain the diff, and let them read it and try it out.
4. **Open the pull request only after they clearly say yes.** Never open one in the background, or as a side effect of another task.

Until it is released, the extension can check whether the new part exists, and do without it if not.

## How SillyTavern works, and stays

These are product decisions. Work with them.

- **No API is the main one.** Chat Completion and Text Completion are equally important, and so is every provider. A feature should work with all of them where it makes sense. A setting that exists only for one provider needs a strong reason.
- **STscript and the event system are the public API.** The long-term goal is that a script can do almost everything the interface can. When you add a feature, consider which commands, macros and events belong to it.
- **The context is a promise.** Everything that `SillyTavern.getContext()` returns stays compatible. Extensions also import other exported functions directly. That is not a promise, but we try not to break those either.
- **World Info is a free-form prompt tool.** People use it for far more than lore, with thousands of entries. So are regex scripts: hundreds at once, on displayed text and on prompts, is normal use.
- **There are already too many toggles.** Add a setting only if many users need to choose. Often a slash command is enough for the few who do.
- **User accounts are separate profiles, not a security boundary for a public service.** Hosting for many users is not supported. Several browser windows on the same account are not supported either; fixes for that are fine when they are simple.
- **Character cards follow the V2 spec closely. V3 is a suggestion.** SillyTavern supports some of it and does not promise the rest. No character site gets special treatment.

## Where else does this happen?

The most common review comment is that a change works in one place and misses its siblings. Before you call a change done, go through this list. For each line, check the code, or know why it does not apply.

- Solo chats **and** group chats
- Streaming **and** non-streaming
- Chat Completion **and** Text Completion, plus NovelAI and KoboldAI / Horde where they share the path
- Send, swipe, regenerate, continue, impersonate, quiet (background) generations, and dry runs
- Presets and Connection Profiles: is a new setting saved, loaded, exported and imported?
- **Old saved data**: chats, characters, settings and presets from earlier versions
- The same action through the interface, a slash command, and an extension
- The built-in extensions in `public/scripts/extensions/`: search them for every function, event or selector you changed
- Phone-sized screens and touch
- User accounts: files belong to the user who sent the request

Search for every caller and every sibling `case` before you edit, not after a reviewer finds them.

## Compatibility

- Members of `getContext()` keep their names, parameters and results. This is a promise.
- For other exported functions, try hard not to rename, remove or reorder parameters, because extensions import many of them. Add optional behaviour through an options object: `doThing(text, { trim = false } = {})`.
- If a signature has to change, keep the old form working where you can, with a small shim that converts the old arguments. `saveReply()` in `public/script.js` is an example. Mark it `@deprecated` and name the replacement.
- Keep event names and payloads, slash command names, arguments and return values, macro names, HTML ids and classes that extensions use, server routes, and saved data formats.
- If an extension or another module needs to know about something, add an event for it. Do not add globals or special cases for one extension.
- When you replace a saved field, read the old one too, and never drop data you do not recognise.

## Working in the code

- **Reuse before you write.** Look in `public/scripts/utils.js`, `public/scripts/popup.js`, `src/util.js` and the files next to yours. Many rejected helpers already existed.
- Match the style of the file. Four spaces, single quotes, semicolons, trailing commas, LF line endings. ESLint checks most of it.
- Change only what the task needs. Do not reformat, rename or reorder other code, and do not touch unrelated comments.
- Comment the reason, not the action. No "now we do X" comments, and no comments about the conversation or an earlier version of your change.
- Use JSDoc with types on exported functions. Shared types live in `public/global.d.ts`.
- Name constants instead of repeating magic strings and numbers. Name booleans positively (`enabled`, not `notDisabled`).
- Do not hide errors. An empty `catch` or a silent fallback turns a bug into lost data.
- Do not hard-code a list of models when the API can return one.
- No leftover debug logging.

## Set up, run and check

Node.js 20 or newer.

```sh
npm ci
npm run lint
```

To try something in a running server, use a checkout that nobody uses for real: a fresh clone, or a new `git worktree`. **Do not start a test server in the folder of someone's own SillyTavern.** On start, the server moves files from older versions, such as `public/css/user.css`, out of the checkout and into the data folder. A separate data folder alone does not protect them.

In that fresh checkout, after `npm ci`:

```sh
mkdir test-results
node server.js --configPath ./test-results/config.yaml --dataRoot ./test-results/data --port 8011 --listen false --browserLaunchEnabled false
```

The folder has to exist before the first start. `test-results/` is ignored by Git.

Some work is better with real data, such as an extension for long chats or big lorebooks. That is fine **when the person decides it**. Tell them first that you, and the service that runs you, will see what you read. Ask them to make a backup, read only what the task needs, and let them do the clicking in their own SillyTavern. Never run automated tests on real data, never open `secrets.json`, and never commit or upload chats, characters, settings or other private files from `data/`, or `config.yaml`. An extension with its own repository in `data/<user>/extensions/` can be committed as usual, but keep copies of real data out of its folder.

Unit tests have their own package:

```sh
npm ci --prefix tests
npm run test:unit --prefix tests
```

Pull requests are checked with ESLint and the unit tests. Browser tests are run locally; see [st-testing](.agents/skills/st-testing/SKILL.md).

For a change to the interface or to generation, also try it in a running SillyTavern. Passing tests do not show that a button works. If you could not try something, say so plainly.

## Keep it reviewable

One pull request does one thing. The soft limit is **200 changed lines of code**. Added, deleted and replaced lines count, and a replaced line counts once. Only code that runs in SillyTavern and has to be maintained counts. Tests of any kind, documentation, translations, and npm or build files do not.

- **A bit over 200** is fine when it is still one thing.
- **Around 500** is usually two or three changes. Split it.
- **1000 or more** will likely not be reviewed as it is. Stop, and agree on a plan in an issue first.

Useful places to split, in order:

1. A bug fix you found on the way is its own pull request.
2. Moving or renaming code goes first, with no change in behaviour.
3. Shared groundwork goes next: a helper, an event, a server route. It must make sense alone.
4. Then the smallest version a user can use from start to finish.
5. Then the extras: more options, commands, macros, polish.

Each step must work when the later ones never arrive. Do not split by file or by layer if that leaves something broken or unused. Open the next pull request when the earlier one is settled, because review often changes what follows.

## Do not rewrite pushed commits

Once a branch is pushed, **do not amend, squash or rebase its commits, and do not force-push**. This includes drafts. Other people may already review, test or build on that branch, and a rewrite breaks their copy and hides what changed since they last looked.

- Put every fix in a new commit.
- To update the branch, or to solve conflicts, merge `staging` into it.
- In a stack of pull requests, merge the updated parent branch into the next one. When the parent was merged, change the target of the next one to `staging` and merge `staging` into it.

Nearly all pull requests are squashed into one commit, so a clean history in the branch gains nothing. There are two exceptions: a branch that you pushed moments ago and nobody has used yet, and private data or a key that has to go. Replace such a key too, because a rewrite does not make it secret again.

## Documentation

The docs live in their own repository, [SillyTavern-Docs](https://github.com/SillyTavern/SillyTavern-Docs).

- If your change alters something the docs already describe, update the docs and link that pull request.
- A big feature needs docs too.
- For smaller things that are not documented yet, consider it. It helps, but it is not required.

## Before you open the pull request

Read [CONTRIBUTING.md](CONTRIBUTING.md). Then:

- [ ] It targets `staging`, also when the feature is already in [`vibely`](CONTRIBUTING.md#the-vibely-branch).
- [ ] You read your own full diff, and every changed line belongs to this change.
- [ ] `npm run lint` and the unit tests pass.
- [ ] You went through [Where else does this happen?](#where-else-does-this-happen)
- [ ] A bug fix has a test that fails without it, where a test is practical.
- [ ] Every new visible text went through the steps in [st-ui-text](.agents/skills/st-ui-text/SKILL.md#do-this-every-time), and can be translated.
- [ ] New controls work with the keyboard.
- [ ] The description says why, what changed, and how to test it. Short and in your own words.
- [ ] It says honestly what was tested, and what was not.

The person who opens the pull request is responsible for the code and has to be able to explain it. Suggest one when it makes sense, but open it only after they have seen the final change and said yes. Do not answer reviewers on their behalf without them reading it first.

## Code Review Rules

Review the proposed change against [CONTRIBUTING.md](CONTRIBUTING.md) and this guide. Help the contributor reach a reviewable, working contribution, rather than merely collecting defects.

- Start with a material contribution-policy mismatch if there is one. Explain the appropriate route and link the relevant policy: a provider extension or Custom (OpenAI-compatible) for a new named external provider; prior issue discussion for new first-party integrations, macro-system changes, dependencies, frameworks or major rewrites. Existing-provider maintenance and ordinary bug fixes are welcome. Do not equate an unconfirmed maintainer discussion with proof that no discussion happened.
- Check the target branch and scope. Normal changes target `staging`, not `vibely` or `release`; respect the exceptions in CONTRIBUTING.md. Apply the 200-line soft limit to maintained executable code only: tests, docs, translations and build files are excluded. For materially oversized or unrelated changes, identify concrete independently useful pieces and a reasonable order to split them. Do not flag a modest excess by itself.
- Trace changed behavior through the applicable paths in [Where else does this happen?](#where-else-does-this-happen). Cite an actual missed sibling, caller or persisted-data path, not a generic checklist. Preserve extension contracts, old saved formats and unknown data fields. Distinguish guaranteed public APIs from other exports that we try to keep compatible.
- A bug fix should include a practical regression test when one is feasible; a new user-facing behavior should have a credible way to exercise it. For changed documented behavior, point to the affected docs page or linked docs PR. Do not claim a test or a manual run passed unless there is evidence.
- Flag material unrelated rewrites or gratuitous duplication when they make the change harder to maintain or review; name an existing helper or pattern that can be used instead. Do not flag harmless personal style, lint-only issues or code that existed before this PR.

### Contributor-facing feedback

Use clear English and a constructive, direct tone. For each consequential finding, say what fails or conflicts with policy, why it matters, and the smallest useful next step. Cite the changed line and the relevant policy or affected caller. Where the intended contribution needs a different route, explain how to preserve its purpose through that route rather than demanding arbitrary changes. Group findings that have the same root cause; prioritize issues that would otherwise waste contributor or maintainer time. If a necessary fact cannot be verified, ask for that specific evidence instead of asserting a failure. Do not paste the whole checklist, speculate about whether a contributor used AI, or promise acceptance/rejection on behalf of maintainers. If a finding would disclose a vulnerability, do not publish its details; point to [SECURITY.md](SECURITY.md) and private reporting instead.
