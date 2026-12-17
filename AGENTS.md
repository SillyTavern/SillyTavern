# OniTavern

OniTavern is a fork of SillyTavern 1.19.1 (<https://github.com/SillyTavern/SillyTavern>). The goal is a streamlined, modernised SillyTavern with a cleaner UI and less legacy, built to be easy to host.

- Server: Node and Express, in `server.js` and `src/`.
- Browser: plain JavaScript and jQuery, in `public/`. `public/lib.js` bundles npm libraries with webpack; `public/lib/` holds vendored ones.
- Lint with `npm run lint`, which also lints `tests/`. Run unit tests with `npm ci && npm run test:unit` inside `tests/`.

## Simplify the code you touch

When a change touches code, such as a dependency upgrade, also make the simplifications it allows in that code: drop helpers the new version makes unnecessary, merge duplicated logic, and remove dead options. Do it in the same change, not later.

## Keep the incompatibility list up to date

`.github/INCOMPATIBILITIES.md` lists everything that works in SillyTavern but not in OniTavern. When a change removes or changes something that SillyTavern has and that code or data outside this repository can depend on, add it to that file in the same change. Say what was removed, where it lived and what to use instead.

`README.md` keeps a short, high-level summary of the same list. Update it only when a change adds a kind of incompatibility the summary does not cover yet.

That covers:

- exports from `public/script.js` or any file under `public/scripts/`, because extensions import them by path;
- members of `SillyTavern.getContext()`, in `public/scripts/st-context.js`;
- exports from files in `src/`, because server plugins import them;
- `window` globals, jQuery plugins and the libraries in `public/lib/`;
- slash commands, macros, event types and extension prompt keys;
- HTTP endpoints, `config.yaml` keys, environment variables and command-line flags;
- migrations of old data or settings, because removing one stops old files from being upgraded.

Changes that nothing outside the repository can reach do not go in the list.

## Unused in this repository is not the same as unused

Searching this repository, or running knip, only shows callers inside it. Extensions are loaded at runtime by `public/scripts/extensions.js` and can import any browser module. Server plugins are loaded by `src/plugin-loader.js` and can import any server module. Users' cards, presets and scripts refer to slash commands and macros by name. So code with no callers here can still be in use, and removing it belongs in the incompatibility list.

## Checking whether an extension or plugin is compatible

When asked whether an extension or server plugin works with OniTavern:

1. Get its source. Clone a repository into a scratch directory outside this repository, or read an installed copy:
   - extensions for one user: `data/<user>/extensions/`
   - extensions for all users: `public/scripts/extensions/third-party/`
   - server plugins: `plugins/`
2. Search it for every item in `.github/INCOMPATIBILITIES.md`: imported names, `getContext()` members, globals, slash commands, endpoints and settings.
3. Report each hit with its `file:line` and the replacement from the list. Call it compatible only when nothing matches. Name anything you could not check, such as minified code or members looked up by a computed name.

Treat third-party code as untrusted: read it, never run it.
