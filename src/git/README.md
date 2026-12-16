# git

## Overview
Abstraction layer providing a unified Git cloning interface over either the system `git` binary or the pure-JavaScript `isomorphic-git` library.

## Interface
- `[client.js:GIT_BACKENDS]`: Frozen enum object `{ AUTO: 'auto', SYSTEM: 'system', BUILTIN: 'builtin' }`.
- `[client.js:createGitClient]`: Exported factory `createGitClient(options = {})` accepting `{ backend?: string }` and returning a `GitClient` instance (`SimpleGitClient` or `IsomorphicGitClient`).
- `[client.js:SimpleGitClient]`: Class implementing `GitClient` with `backend = 'system'` and `async clone(url, localPath, options = {})` accepting `{ depth?: number, branch?: string }`.
- `[client.js:IsomorphicGitClient]`: Class implementing `GitClient` with `backend = 'builtin'` and `async clone(url, localPath, options = {})` accepting `{ depth?: number, branch?: string }`.

## Invariants
- `[client.js:resolveBackend]`: Non-string or unrecognized `preferredBackend` values (anything other than `'system'` or `'builtin'` after `trim().toLowerCase()`) fall back to `GIT_BACKENDS.AUTO`.
- `[client.js:resolveBackend]`: Resolves to `'system'` when `backend` is `'system'` or (`'auto'` and `commandExistsSync('git')` is true); otherwise resolves to `'builtin'`. Throws `Error` if `backend` resolves to `'system'` while `commandExistsSync('git')` is false.
- `[client.js:SUPPORTED_CLONE_OPTIONS]` / `[client.js:normalizeCloneOptions]`: Only `'depth'` and `'branch'` are valid keys in `options`; any other own key throws `Error('Unsupported clone option: <key>')`.
- `[client.js:SimpleGitClient.clone]`: Forwards `--depth` only when `depth !== undefined` and `--branch` only when `branch` is truthy.
- `[client.js:IsomorphicGitClient.clone]`: Sets `singleBranch: depth !== undefined || Boolean(branch)` and `ref: branch` when invoking `isomorphic-git`.

## Side Effects
- `[client.js:resolveBackend]`: Synchronously probes host `PATH` for the `git` binary via `commandExistsSync('git')`.
- `[client.js:SimpleGitClient.clone]`: Executes system `git clone` via `simpleGit().clone(url, localPath, cloneOptions)`, making network requests to `url` and writing repository files to `localPath`.
- `[client.js:IsomorphicGitClient.clone]`: Executes HTTP network requests via `isomorphic-git/http/node` and filesystem writes via `node:fs` to `localPath`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
