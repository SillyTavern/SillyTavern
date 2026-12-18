# electron

## Overview
Desktop wrapper that bootstraps the SillyTavern Node.js server and hosts its UI inside an Electron `BrowserWindow`.

## Interface
- `[package.json:main]`: Package entry module `index.js` (`"type": "module"`, dependency `"electron": "^41.1.1"`).
- `[package.json:scripts.start]`: Runs `electron .`.
- `[package.json:scripts.test]`: Exits 1 with `"Error: no test specified"`.
- `[index.js:--width]` / `[index.js:--height]`: CLI integer options parsed via `yargs` (defaults: `800` and `600`).
- `[index.js:createSillyTavernWindow]`: Internal window factory creating an Electron `BrowserWindow` and loading `appUrl` (no ES module exports in `index.js`).
- `[index.js:startServer]`: Internal async bootstrapper that listens for server startup and imports the server entrypoint.
- `[start.sh:npm run start]`: Bash launcher installing production dependencies and running `npm run start -- "$@"`.
- `[Start.bat:npm run start]`: Windows batch launcher installing production dependencies (`--ignore-scripts`) and running `npm run start server.js %*`.

## Invariants
- `[index.js:createSillyTavernWindow]`: Requires `appUrl` to be truthy; otherwise logs `'The server has not started yet.'` to `console.error` and returns without opening a window.
- `[index.js:cliArguments]`: Window dimensions default to `width = 800` (`[index.js:--width]`) and `height = 600` (`[index.js:--height]`).
- `[index.js:app.whenReady]`: On macOS `'activate'`, creates a window only when `BrowserWindow.getAllWindows().length === 0`.
- `[index.js:window-all-closed]`: Calls `app.quit()` only when `process.platform !== 'darwin'`.
- `[index.js:startServer]`: Changes working directory to `sillyTavernRoot` (`../..` relative to `index.js`) before dynamically importing `../server-global.js`.

## Side Effects
- `[index.js:startServer]`: Mutates process working directory via `process.chdir(sillyTavernRoot)`, registers a listener on `serverEvents` for `EVENT_NAMES.SERVER_STARTED`, and imports `../server-global.js` to start the SillyTavern HTTP server.
- `[index.js:createSillyTavernWindow]`: Opens an Electron `BrowserWindow` and calls `.loadURL(appUrl)`.
- `[index.js:app.whenReady]` / `[index.js:window-all-closed]`: Registers Electron lifecycle hooks and terminates the Electron process on non-darwin window close.
- `[start.sh:npm i]` / `[Start.bat:npm install]`: Runs `npm` dependency installation in the `src/electron` directory before launching Electron.

## Verification
- Note: `[package.json:scripts.test]` in this sub-package exits 1 (`"Error: no test specified"`). Root repository verification:
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
