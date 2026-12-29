# Backend guide

For the Node.js server: `src/`, `server.js`, `plugins.js` and `default/config.yaml`. Read the [root guide](../AGENTS.md) first.

It is an Express 4 app in plain ES modules, running on Node.js 20 and newer, on Windows, Linux, macOS, Android (Termux) and Docker.

## Where things are

| Area | Files |
| --- | --- |
| Start-up and middleware | `server-main.js`, `server-startup.js`, `middleware/` |
| Routes | `endpoints/`, registered in `server-startup.js` |
| Generation requests | `endpoints/backends/`, `prompt-converters.js` |
| Constants and provider lists | `constants.js` |
| API keys | `endpoints/secrets.js` |
| User accounts and folders | `users.js` |
| Helpers | `util.js` |
| Server plugins | `plugin-loader.js` |
| Default content and configuration | `../default/` |

## Routes

- Add routes to the router of the matching file in `endpoints/`. Almost all are `POST` with a JSON body.
- A route is public API. Extensions and scripts call it. Keep the path, the request fields and the response shape. If a route has to move, add a redirect in `redirectDeprecatedEndpoints()`.
- Check the input and answer `400` for bad requests. Log the cause on the server, and send the client no stack traces or file paths.
- Send a response on every path, exactly once. For streams, stop the upstream request when the client disconnects.
- Do not parse provider answers differently in the interface. Where you can, turn them into one common field on one side.

## Files and user data

- Always use `request.user.directories`. Never build a path from a fixed `data/default-user`.
- **Treat every name from a request as hostile.** Use `sanitize-filename` for names, `getFileNameValidationFunction()` for body fields, and `resolveFileInDirectory()` or `isPathUnderParent()` to check that a path stays inside its folder. Look at how the neighbouring route does it.
- Write with `write-file-atomic`, so a crash cannot leave half a file.
- Never overwrite user data because reading it failed. An unreadable file is an error to report, not an empty object to save.
- Keep fields you do not know when you read and write characters, chats, World Info or settings. They belong to an extension or a newer version.

Character cards are read and written as V2 (`endpoints/characters.js`, `character-card-parser.js`). V3 data is accepted on import. V3 features are added when they are useful here, not to follow the spec.

## Requests to other servers

- Read keys with `readSecret()` and keep them on the server. Do not log keys or full request headers, and do not send keys to the browser.
- When a request, a card or an imported file decides the address, pass `getUntrustedRequestAgent()` from `private-request-filter.js` as the agent. Otherwise someone can make the server read addresses inside the user's network.
- Do not pass a provider's `401` on to the browser for our own route. With basic authentication on, the browser takes it as its own login failing.
- Handle timeouts, errors that are not JSON, and empty answers.

For provider and generation code, also read [st-generation](../.agents/skills/st-generation/SKILL.md).

## Configuration

New options go into `default/config.yaml` with a comment and a default that keeps the current behaviour. Read them with `getConfigValue(key, default, type)`. To rename one, add it to `keyMigrationMap` in `config-init.js`. The options are documented in `Administration/config-yaml.md` in the docs repository.

## Security

- The server usually runs on someone's own computer or home network. Accounts separate profiles. They do not make SillyTavern safe as a public service, and features that depend on that are not accepted.
- That is no reason to weaken what exists: CSRF protection, whitelist, host check, login, and the limits between user folders.
- If you find a weakness, stop and follow [SECURITY.md](../SECURITY.md). Do not describe it in a public pull request.

## Dependencies

Check Node.js itself, `util.js` and the installed packages first. A new package needs a reason and an issue. No native modules that have to compile, because they break installs on phones and Windows.

## Server plugin or core?

If only one extension needs a route, it may be a [server plugin](https://docs.sillytavern.app/for-contributors/server-plugins/). Plugins are off by default, so an extension should work without one where it can. Extensions that need keyed requests to a provider can often use `providerRequests` from the context instead.

## Check

Run `npm run lint` and the unit tests. Route handlers can be tested without starting a server; see [st-testing](../.agents/skills/st-testing/SKILL.md).

## Code Review Rules

- Flag route changes that break existing callers through altered paths, request fields, response shapes or responses missing on reachable paths. Explain what caller fails and how to keep the route compatible.
- Check changed file writes against the file-ownership and persistence rules above. Do not treat unreadable data as empty or silently discard unknown fields. Flag a concrete data-loss or wrong-account path; use the established utilities.
- Check changed provider requests for relevant timeout, cancellation, error and empty-response handling. Keep existing provider-neutral behavior intact. Do not expose private security findings in public comments; follow [SECURITY.md](../SECURITY.md) and the root review guidance.
