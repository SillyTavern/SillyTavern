# Docker

## Overview
The `docker` component provides container orchestration, runtime entrypoint initialization, and Docker image build tooling for running SillyTavern in a containerized environment. It defines the Compose service configuration, prepares persistent directories and default configuration on startup, optionally aligns `node` user permissions via `PUID`/`PGID`, and compiles frontend distribution assets during image builds.

## Interface
- `[build-lib.js:middleware]` - Module-level build script importing `getWebpackServeMiddleware` from `../src/middleware/webpack-serve.js` and invoking `middleware.runWebpackCompiler({ forceDist: true })` (no exported symbols).
- `[docker-compose.yml:services.sillytavern]` - Compose service `sillytavern` (`build: ..`, `container_name: sillytavern`, `hostname: sillytavern`, `image: ghcr.io/sillytavern/sillytavern:latest`, `restart: unless-stopped`).
- `[docker-compose.yml:ports]` - Maps port `"8000:8000"`.
- `[docker-compose.yml:environment]` - Sets `NODE_ENV=production`, `FORCE_COLOR=1`, and `SILLYTAVERN_HEARTBEATINTERVAL=30`.
- `[docker-compose.yml:volumes]` - Binds `./config:/home/node/app/config`, `./data:/home/node/app/data`, `./plugins:/home/node/app/plugins`, and `./extensions:/home/node/app/public/scripts/extensions/third-party`.
- `[docker-compose.yml:healthcheck]` - Configures container healthcheck `["CMD", "node", "src/healthcheck.js"]` with `interval: 30s`, `timeout: 10s`, `start_period: 20s`, and `retries: 3`.
- `[docker-entrypoint.sh:start_sillytavern]` - Shell function taking `PREFIX` (`$1`) and forwarded CLI arguments (`$@`) passed to `node server.js --listen "$@"`.
- `[docker-entrypoint.sh:PUID]` - Optional environment variable read alongside `PGID` when running as UID `0` to reconfigure the `node` user UID.
- `[docker-entrypoint.sh:PGID]` - Optional environment variable read alongside `PUID` when running as UID `0` to reconfigure the `node` group and user GID.
- `[docker-entrypoint.sh:CORE_DIRS]` - Space-delimited list of core directories: `config data plugins public/scripts/extensions/third-party backups`.
- Subdirectories: None (runtime mount directories such as `config`, `user`, `extensions`, `data`, and `dist` are gitignored and have no tracked child contracts).

## Invariants
- `[docker-entrypoint.sh:MOUNTED_DIRS]` - Mounted paths read from `/proc/mounts` under `/home/node/app` resolve to their parent directory unless `PARENT_DIR` equals `/home/node/app`, in which case `$mount` is appended directly to avoid scanning or changing ownership on the application root.
- `[docker-entrypoint.sh:CHECK_DIRS]` - Combines `CORE_DIRS` and `MOUNTED_DIRS` via `sort -u` and ensures every directory path exists before server initialization.
- `[docker-entrypoint.sh:EXEC_PREFIX]` - Sets `EXEC_PREFIX="su-exec node:node"` only when `$(id -u) = "0"` and both `PUID` and `PGID` are non-empty; otherwise sets `EXEC_PREFIX=""` (running as root when UID is `0` without `PUID`/`PGID`, or strictly non-root without permission mutation when UID is non-zero).
- `[docker-entrypoint.sh:config/config.yaml]` - Ensures `config/config.yaml` exists before running `npm run init` and `server.js` by copying `default/config.yaml` when missing.

## Side Effects
- `[build-lib.js:runWebpackCompiler]` - Awaits `middleware.runWebpackCompiler({ forceDist: true })` at module top level to build webpack distribution output.
- `[docker-compose.yml:volumes]` - Mounts host directories `./config`, `./data`, `./plugins`, and `./extensions` into `/home/node/app/...`.
- `[docker-compose.yml:healthcheck]` - Executes `node src/healthcheck.js` on a 30s interval inside the running container.
- `[docker-entrypoint.sh:RAW_MOUNTS]` - Reads `/proc/mounts` using `awk` for mounts under `/home/node/app`.
- `[docker-entrypoint.sh:mkdir]` - Creates missing paths in `CHECK_DIRS` with `mkdir -p "$dir"` and logs status or warnings to stdout/stderr.
- `[docker-entrypoint.sh:groupmod]` - When UID is `0` and both `PUID` and `PGID` are set, mutates the `node` group GID via `groupmod -o -g "$PGID" node`.
- `[docker-entrypoint.sh:usermod]` - When UID is `0` and both `PUID` and `PGID` are set, mutates the `node` user UID/GID via `usermod -o -u "$PUID" -g "$PGID" node`.
- `[docker-entrypoint.sh:chown]` - When UID is `0` and both `PUID` and `PGID` are set, recursively runs `chown -R node:node "$dir"` on `CHECK_DIRS` entries whose `stat -c '%u'`/`'%g'` differ from `PUID`/`PGID`, and runs `chown node:node "config/config.yaml"`.
- `[docker-entrypoint.sh:cp]` - Copies `default/config.yaml` to `config/config.yaml` (under `$PREFIX` if set) when `config/config.yaml` does not exist.
- `[docker-entrypoint.sh:npm]` - Executes `$PREFIX npm run init` prior to server startup.
- `[docker-entrypoint.sh:exec]` - Replaces the entrypoint process with `exec $PREFIX node server.js --listen "$@"` and writes startup mode logs to stdout.

## Verification
- No component-specific unit tests or lint targets exist in `docker/` (the repo-root `npm run test:unit --prefix tests` and `npm run lint` commands do not cover `docker/docker-entrypoint.sh`, `docker/docker-compose.yml`, or `docker/build-lib.js`).
- Repo-root checks (do not cover `docker/`):
  - `npm run test:unit --prefix tests`
  - `npm run lint`
