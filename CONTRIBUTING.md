# How to contribute to SillyTavern

## Setting up the dev environment

1. Required software: git and node.
2. Recommended editor: Visual Studio Code.
3. You can also use GitHub Codespaces which sets up everything for you.

## Getting the code ready

1. Register a GitHub account.
2. Fork this repository under your account.
3. Clone the fork onto your machine.
4. Open the cloned repository in the code editor.
5. Create a git branch (recommended), review the [git book](https://git-scm.com/book/en/v2/Getting-Started-About-Version-Control) if you haven't.
6. Make your changes and test them locally.
7. Commit the changes and push the branch to the remote repo.
8. Go to GitHub, and open a pull request, targeting the appropriate upstream branch.

## Contribution guidelines

### Maintain code quality

Our standards are pretty low, but make sure the code is not too ugly:

- Run VS Code's autoformat when you're done.
- Check with ESLint by running `npm run lint`, then fix the errors.
- Use common sense and follow existing naming conventions.

### Use the correct target branch

Create pull requests for the `staging` branch, 99% of contributions should go there. That way people could test your code before the next stable release.

You can still send a pull request for `release` in the following scenarios:

- Updating README.
- Updating GitHub Actions.
- Hotfixing a critical bug.

Project maintainers will test and can change your code before merging. To keep our workflow smooth, please ensure the following:

- The "Allow edits from maintainers" option is checked.
- Don't force-push a branch that others can already see, drafts included. Add new commits, and merge `staging` into your branch instead of rebasing it. Pull requests are squashed when they are merged, so extra commits don't matter.

### The `vibely` branch

`vibely` is a separate branch for big features, large changes, and testing several of them together. The normal workflow stays the same: every pull request targets `staging`, and a feature reaches a release only through `staging`.

- Maintainers merge features into `vibely` while their pull requests are still open. They decide what goes in. If your big feature should be tested there, say so in its issue or pull request.
- `vibely` is not stable. `staging` should always be usable, but `vibely` can break and can damage data. Run it in a separate folder. If you use an existing installation, make a backup and use a second user account.
- How often it changes varies. Sometimes it is far ahead of `staging`, and sometimes it is not used at all.
- The [vibely website](https://sillytavern.github.io/vibely/) lists what is in it, how to test it, and what feedback is wanted.

Features still need testing after they are merged into `staging`.

### Make contributions small and testable

To make sure that your contribution remains testable and reviewable, try not to exceed a soft limit of **200 changed lines of code** per pull request. Added, deleted and replaced lines count, and a replaced line counts once. If you have more to contribute, split it into multiple pull requests.

Only code that runs in SillyTavern and has to be maintained counts towards the limit. Tests of any kind, documentation, translations, and npm or build files do not count. [AGENTS.md](AGENTS.md#keep-it-reviewable) has practical advice on what is too big and where to split.

We can also consider creating a separate feature branch for more substantial changes, but please discuss it with the maintainers first. For example:

- Leave the main larger PR as a draft so it can be used to discuss the implementation.
- Split each group of functions or features into a ~200 line PR so it can be properly reviewed and merged to staging or a feature branch.
- If there are large codependent changes that cannot be split, start with the most utilized dependencies and stub dependent functions.
- Each will be reviewed and tested one by one, merging into the feature branch as they're ready.
- Do not create all branches in advance, as subsequent changes made in previous commits as a result of test/review may create a lot of merge conflicts.

### Provide clear descriptions of your changes

Write at least somewhat meaningful PR descriptions and commit messages. There's no "right" way to do it, but the following may help with outlining a general structure:

- What is the reason for a change?
- What did you do to achieve this?
- How would a reviewer test the change?

### Discuss new provider integrations before implementing them

Do not use a completed pull request as the first product discussion for a new named external provider or service.

- Model routers, resellers, rerouters, gateways, and aggregators should use **Custom (OpenAI-compatible)** and publish provider-owned setup instructions. A third-party UI extension can register the service as a named Custom provider: it then appears by name in the Chat Completion source list, with its endpoint, model list, key handling and request adjustments in place. The guide is [Build a provider extension](https://docs.sillytavern.app/for-contributors/provider-integrations/#option-1-build-a-provider-extension), and the [provider extension example](https://github.com/SillyTavern/Extension-ProviderExample) is a working extension to fork. Anything beyond that may be implemented as a third-party UI extension or server plugin.
- New first-party model, TTS, speech, web search, image, vectorization, embedding, reranking, and similar integrations are exceptional and should begin with a public issue and maintainer discussion before implementation.
- Existing-provider maintenance and provider-neutral improvements to generic compatibility remain welcome.

Read [Integrating an External Provider](https://docs.sillytavern.app/for-contributors/provider-integrations/) before starting implementation.

### We (likely) don't speak your language

English is the primary language of communication in this project. Please use only English when writing commit messages, PR descriptions, comments and other text. This does not apply to contributions to localization files.

### Legal stuff

Mind the license. Your contributions will be licensed under the GNU Affero General Public License. If you don't know what that implies, consult your lawyer.

## Use of AI coding assistance tools ("Vibe Coding")

We do not prohibit nor encourage the use of AI tools for coding assistance to help you write code, documentation, etc. This includes specialized IDEs, plugins and add-ons, chat interfaces, etc. However, please keep in mind the following:

- Point your tool to [AGENTS.md](AGENTS.md) before it starts. It explains how SillyTavern works, what to check, and which ideas need an issue first. It also links guides for the frontend, the backend, extensions, macros, STscript, World Info and more. Many tools read it on their own. If yours does not, ask it to read the file.
- No matter who (or what) wrote the code, you are responsible for it. Make sure to carefully review and test everything before committing, and be ready to discuss and fix any issues that may arise during the review.
- Maintainers can reject reviewing and accepting PRs of very low quality, i.e. if the time to fix the issues exceeds the time to write the code from scratch.
- Avoid common mistakes attributed to AI tools, such as: adding/removing unrelated comments, excessive logging, unawareness of the project context and conventions, etc.
- You are allowed, but not required, to trigger AI tools that are added to the project by maintainers (Gemini, Copilot, Codex). Keep in mind that any feedback (comments, suggestions) that these tools generate is not a call to action; make sure to properly assess it before applying.

## Further reading

1. [How to integrate an external provider](https://docs.sillytavern.app/for-contributors/provider-integrations/)
2. [How to write UI extensions](https://docs.sillytavern.app/for-contributors/writing-extensions/)
3. [How to write server plugins](https://docs.sillytavern.app/for-contributors/server-plugins)
