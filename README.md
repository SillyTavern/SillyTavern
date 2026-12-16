# SillyTavern

LLM Frontend for Power Users

## Resources

- GitHub: <https://github.com/SillyTavern/SillyTavern>
- Docs: <https://docs.sillytavern.app/>
- Discord: <https://discord.gg/sillytavern>
- Reddit: <https://reddit.com/r/SillyTavernAI>

## License

AGPL-3.0

## System Overview
SillyTavern is a Node.js (`>= 20`) Express server paired with a browser-served single-page application (`public/`) and optional Electron (`src/electron/`) and Docker (`docker/`) deployment wrappers. The backend handles multi-user account storage, CSRF and authentication middleware, configuration/CLI bootstrapping, server plugins, character card/archive parsing, prompt conversion, and SSRF-filtered proxying to external AI completion, image, TTS, and search providers. The frontend (`public/`) bundles third-party libraries via Webpack (`public/lib.js`), orchestrates chat/character/generation state (`public/script.js`), evaluates Chevrotain macros (`public/scripts/macros/`), executes STscript slash commands (`public/scripts/slash-commands/`), and runs built-in UI extensions (`public/scripts/extensions/`).

## Local Interface & Invariants
- **Entrypoints & Scripts**:
  - `[server.js:CommandLineParser]`: CLI entrypoint (`#!/usr/bin/env node`) parsing `process.argv` and loading `./src/server-main.js`.
  - `[package.json:main]`, `[package.json:bin.sillytavern]`, `[package.json:scripts]`: ESM package (`"type": "module"`, version `1.19.1`, `AGPL-3.0`) exposing `server.js`, binary `./src/server-global.js`, and npm scripts (`init`, `start`, `debug`, `start:global`, `start:electron`, `start:deno`, `start:bun`, `start:no-csrf`, `lint`, `lint:fix`, `plugins:update`, `plugins:install`).
  - `[plugins.js:command]`: CLI script accepting `process.argv[2]` (`update` or `install <plugin-git-url>`) and reading `process.env.SILLYTAVERN_GIT_BACKEND` (default `'auto'`).
  - `[recover.js:main]`: CLI password recovery script accepting `process.argv[2]` (`userAccount`) and optional `process.argv[3]` (`userPassword`).
  - `[start.sh:$@]`: Bash launcher forwarding `"$@"` to `node "server.js" "$@"`.
  - `[webpack.config.js:getPublicLibConfig]`: Default-exported `getPublicLibConfig({ forceDist = false, pruneCache = false } = {})` returning a Webpack `Configuration` bundling `public/lib.js` to ES module `lib.js`.
  - `[index.d.ts]`, `[jsconfig.json]`, `[.eslintrc.cjs]`: Global TypeScript declarations (`ServerStartedEvent`, `ServerEventMap`, `NodeJS.Process.serverEvents`, `CookieSessionInterfaces.CookieSessionObject`, `Express.Request.user`, `DATA_ROOT`, `COMMAND_LINE_ARGS`, `FORCE_GLOBAL_MODE`), JS typechecking config (`checkJs: true`, `strictNullChecks: true`, `ES2023`), and root ESLint configuration.
- **Local Invariants**:
  - `[package.json:engines.node]`: Requires Node.js `>= 20`.
  - `[plugins.js:command]`, `[plugins.js:updatePlugins]`, `[plugins.js:installPlugin]`: Exits with code `1` if `process.argv[2]` is missing; ignores hidden directories starting with `'.'` and non-git-root directories (`CheckRepoActions.IS_REPO_ROOT`); skips plugins with `log.total === 0` ahead of `HEAD`; refuses to clone if target `pluginPath` already exists (`fs.existsSync(pluginPath)`).
  - `[recover.js:userAccount]`: Exits with code `1` if `process.argv[2]` is missing; hardcodes `configPath = './config.yaml'`.
  - `[webpack.config.js:getWebpackRoot]`, `[webpack.config.js:getWebpackCacheVersion]`, `[webpack.config.js:getPublicLibConfig]`: Throws `Error('DATA_ROOT variable is not set.')` unless `forceDist || isDocker()` or `typeof globalThis.DATA_ROOT === 'string'`; keys cache by an 8-byte `shake256` hex digest of `[appVersion.pkgVersion, appVersion.gitRevision, webpack.version]`; outputs an ES module (`experiments.outputModule: true`, `libraryTarget: 'module'`).
  - `[start.sh:npm]`: Checks `command -v npm` and prints a red warning to stdout if `npm` is missing from `PATH`.
- **Local Side Effects**:
  - `[server.js:DATA_ROOT]`: Assigns `globalThis.DATA_ROOT` and `globalThis.COMMAND_LINE_ARGS`, calls `process.chdir(serverDirectory)`, logs startup environment, and dynamically imports `./src/server-main.js`.
  - `[plugins.js:updatePlugins]`, `[plugins.js:installPlugin]`: Changes working directory to `__dirname`, inspects `./plugins`, and executes git `fetch`, `revparse`, `log`, `pull`, or shallow `clone` (`{ depth: 1 }`) via `createGitClient`.
  - `[recover.js:main]`: Calls `setConfigFilePath('./config.yaml')`, imports `./src/recover-password.js`, and runs `recoverPassword(configPath, userAccount, userPassword)`.
  - `[start.sh:npm]`: Changes directory to script location, exports `NODE_ENV=production`, runs `npm install --no-save --no-audit --no-fund --loglevel=error --no-progress --omit=dev --ignore-scripts`, and launches `node "server.js" "$@"`.
  - `[webpack.config.js:appVersion]`, `[webpack.config.js:pruneWebpackCache]`: Evaluates top-level `await getVersion()` on load and recursively deletes stale cache directories via `fs.rmSync` when `pruneCache` is true.

## Subdirectories & System Boundaries
- **Docker**: [docker/README.md](./docker/README.md) - Container orchestration (`docker-compose.yml`), `PUID`/`PGID` entrypoint setup (`docker-entrypoint.sh`), and Webpack dist build script (`build-lib.js`).
- **Public Frontend**: [public/README.md](./public/README.md) - Browser-served SPA (`index.html`, `login.html`, `script.js`, `lib.js`), vendored client libraries (`./public/lib/README.md`), core frontend modules (`./public/scripts/README.md`), autocomplete, macros, slash commands, utilities, and built-in extensions.
- **Server Runtime & API**: [src/README.md](./src/README.md) - Core Node.js Express server (`server-main.js`, `server-startup.js`), multi-user storage/auth (`users.js`), SSRF filtering and proxy networking, card parsers and prompt converters, Electron wrapper (`./src/electron/README.md`), HTTP API routers and AI backends (`./src/endpoints/README.md`), Git client, middleware, PNG encoder, TypeScript card specs, and card validator.

## Global Invariants
- **Configuration & Data Root Precedence**: `[src/util.js:getConfigValue]` and `[src/command-line.js:CommandLineParser.parse]` prioritize `SILLYTAVERN_*` environment variables over `config.yaml`, bind `DATA_ROOT` in global mode (`--global` / `FORCE_GLOBAL_MODE`) to `envPaths('SillyTavern', { suffix: '' }).data`, and synchronize frontend/backend via `X-CSRF-Token` (`[src/server-main.js:csrfSync]`, `[public/script.js:getRequestHeaders]`).
- **Auth, Session & Path Boundaries**: Server routes mounted after `[src/server-main.js:requireLoginMiddleware]` require authenticated session/Basic/SSO state (with `[src/users.js:logSecurityAlert]` aborting `--listen` startup when unauthenticated and unwhitelisted); file-serving and asset endpoints enforce filename validation and `isPathUnderParent` containment; outbound untrusted requests pass through `[src/private-request-filter.js:PrivateRequestAgent.connect]` SSRF filtering.
- **Client-Server State Integrity**: `[public/script.js:saveChat]` enforces backend chat integrity conflict checks (`'OVERWRITE'`) and serialization via `isChatSaving`, while `[public/script.js:Generate]` and `[public/scripts/extensions/connection-manager/index.js]` guard async provider requests against mid-flight context/chat changes.

## Global Side Effects
- **Persistent Filesystem & User Storage**: Initializes and mutates `config.yaml`, `node-persist` user storage (`_storage`), `cookie-secret.txt`, `access.log`, `heartbeat.json`, per-user chats/characters/settings/backups/assets/vectors under `DATA_ROOT`, Webpack caches, and local ONNX/Transformers model caches.
- **Process & Browser Globals**: Mutates Node global HTTP/HTTPS agents, `globalThis.fetch`, `globalThis.DATA_ROOT`, `globalThis.COMMAND_LINE_ARGS`, and browser `globalThis.SillyTavern`, `window` library shims, `accountStorage`, `sessionStorage`, and jQuery `$.ajaxPrefilter`.
- **External Network Integrations**: Executes outbound HTTP/WebSocket/Git traffic to configured LLM, image-generation, TTS, translation, search, asset-catalog, and extension git remotes.

## System Verification
- Run unit tests: `npm run test:unit --prefix tests`
- Run ESLint: `npm run lint`
- Run E2E tests (from `tests/`): `npm run test:e2e --prefix tests`
