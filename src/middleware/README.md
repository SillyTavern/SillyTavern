# middleware

## Overview
Express middleware modules handling access logging, HTTP Basic authentication and rate limiting, IP/host whitelisting, CORS proxying, filename sanitization, cache busting, multipart filename encoding fixes, per-user CSS serving, and Webpack dev/build serving.

## Interface
- `[accessLogWriter.js:getAccessLogPath]`: `() => string` returning the access log file path.
- `[accessLogWriter.js:migrateAccessLog]`: `() => void` migrating legacy `access.log` from CWD.
- `[accessLogWriter.js:accessLoggerMiddleware]`: Default export `() => import('express').RequestHandler`.
- `[basicAuth.js:basicAuthMiddleware]`: Default export `async (request, response, callback) => Promise<any>`.
- `[cacheBuster.js:instance]`: Default export singleton `CacheBuster` instance with `[cacheBuster.js:CacheBuster.shouldBust]`, `[cacheBuster.js:CacheBuster.middleware]` (getter), and `[cacheBuster.js:CacheBuster.bust]`.
- `[corsProxy.js:corsProxyMiddleware]`: Default export `async (req, res) => Promise<any>`.
- `[hostWhitelist.js:hostWhitelistMiddleware]`: Default export `(req, res, next) => any`.
- `[multerMonkeyPatch.js:multerMonkeyPatch]`: Default export `(req, _res, next) => void`.
- `[userCss.js:userCssMiddleware]`: Named and default export `(req, res, next) => void`.
- `[validateFileName.js:forbiddenRegExp]`: Exported `RegExp` for disallowed filename characters.
- `[validateFileName.js:getFileNameValidationFunction]`: `(fieldName) => import('express').RequestHandler`.
- `[validateFileName.js:avatarUrlValidationFunction]`: Default export `getFileNameValidationFunction('avatar_url')`.
- `[webpack-serve.js:getWebpackServeMiddleware]`: Default export `() => devMiddleware` with attached `devMiddleware.runWebpackCompiler({ forceDist = false, pruneCache = false } = {}) => Promise<void>`.
- `[whitelist.js:getWhitelistMiddleware]`: Default export `async () => Promise<import('express').RequestHandler>`.

## Invariants
- `[accessLogWriter.js:knownIPs]` / `[accessLogWriter.js:getAccessLogPath]` / `[accessLogWriter.js:migrateAccessLog]`: Each client IP is logged at most once per process lifetime to `path.join(globalThis.DATA_ROOT, 'access.log')`; migration aborts if CWD `access.log` is absent or the target already exists.
- `[basicAuth.js:basicAuthMiddleware]` / `[basicAuth.js:basicAuthLimiter]`: Missing `'Basic <credentials>'` returns HTTP 401 with `WWW-Authenticate: Basic realm="SillyTavern", charset="UTF-8"`; `RateLimiterMemory` limits attempts per 60s per IP (HTTP 429 with `Retry-After`); per-user auth activates only when both `PER_USER_BASIC_AUTH` and `ENABLE_ACCOUNTS` are true and requires `user.enabled` and matching `getPasswordHash(password, user.salt)`; password parsing preserves colons via `passwordParts.join(':')`.
- `[cacheBuster.js:CacheBuster.shouldBust]` / `[cacheBuster.js:CacheBuster.bust]`: Skips when `!#isEnabled`, `response.headersSent`, or `response.writableEnded`; `#middleware` deduplicates per process via `${handle}-${sha256(userAgent)}` (defaulting to `DEFAULT_USER.handle`) and sets `Clear-Site-Data: "cache"` only when `shouldBust` is true.
- `[corsProxy.js:corsProxyMiddleware]`: Rejects circular requests where `req.params.url` starts with `${req.protocol}://${req.get('host')}` with HTTP 400; strips `headersToRemove`, sets `'accept-encoding': 'gzip, deflate, br'`, and forwards JSON-stringified `req.body` only on `POST`, `PUT`, `PATCH`.
- `[hostWhitelist.js:hostWhitelist]` / `[hostWhitelist.js:hostWhitelistMiddleware]`: Allowed hosts array is frozen with `Object.freeze`; `knownHosts` caps tracking at `maxKnownHosts` (`1000`); passes through via `next()` when `hostWhitelistEnabled` is false.
- `[multerMonkeyPatch.js:multerMonkeyPatch]`: Re-encodes `req.file.originalname` from `latin1` to `utf-8` only if `req.file` exists and always invokes `next()`.
- `[userCss.js:userCssMiddleware]`: Serves `DATA_ROOT/_css/user.css` only on `GET /css/user.css` when present on disk; otherwise calls `next()`.
- `[validateFileName.js:forbiddenRegExp]` / `[validateFileName.js:getFileNameValidationFunction]`: Rejects `/` and `\x00` when `path.sep === '/'` (and `\\` on other platforms), returning HTTP 400 when `req.body[fieldName]` matches.
- `[webpack-serve.js:getWebpackServeMiddleware]`: `devMiddleware` serves `outputFile` only on `GET` requests matching `path.parse(req.path).dir === '/'` and `base === publicLibConfig.output?.filename`.
- `[whitelist.js:whitelist]` / `[whitelist.js:addDockerHostsToWhitelist]` / `[whitelist.js:getWhitelistMiddleware]`: Overrides config whitelist if `./whitelist.txt` exists in CWD; resolves Docker hostnames only when `whitelistDockerHosts` and `isDocker()` are true; rejects non-whitelisted `clientIp` (or `forwardedIp` when `enableForwardedWhitelist` is true) with HTTP 403.

## Side Effects
- `[accessLogWriter.js:enableAccessLog]` / `[accessLogWriter.js:migrateAccessLog]` / `[accessLogWriter.js:accessLoggerMiddleware]`: Reads logging config, synchronously checks/renames `access.log`, mutates `knownIPs`, logs to console, and asynchronously appends via `fs.appendFile`.
- `[basicAuth.js:basicAuthLimiter]` / `[basicAuth.js:basicAuthMiddleware]`: Reads auth/rate-limit config, reads `DATA_ROOT/_errors/unauthorized.html` on 401, queries user storage (`getAllUserHandles`, `storage.getItem`), updates `basicAuthLimiter`, and logs errors.
- `[cacheBuster.js:CacheBuster]`: Reads cacheBuster config, mutates `#keys`, sets `Clear-Site-Data` response header, and logs to console.
- `[corsProxy.js:corsProxyMiddleware]`: Issues outbound HTTP `fetch` to `req.params.url`, streams response via `forwardFetchResponse`, and logs errors.
- `[hostWhitelist.js:validationMiddleware]` / `[hostWhitelist.js:hostWhitelistMiddleware]`: Reads `hostWhitelist.*` config, synchronously reads `DATA_ROOT/_errors/host-not-allowed.html` on block, mutates `knownHosts`, and logs warnings.
- `[multerMonkeyPatch.js:multerMonkeyPatch]`: Mutates `req.file.originalname` in place and logs errors on exception.
- `[userCss.js:userCssMiddleware]`: Checks `fs.existsSync` on `DATA_ROOT/_css/user.css` and streams file via `res.sendFile`.
- `[validateFileName.js:getFileNameValidationFunction]`: Logs validation failure details to `console.error` and sends HTTP 400.
- `[webpack-serve.js:getWebpackServeMiddleware]`: Reads webpack config per request, serves bundle via `res.sendFile`, and `runWebpackCompiler` executes webpack compiler and logs stats.
- `[whitelist.js:whitelist]` / `[whitelist.js:addDockerHostsToWhitelist]` / `[whitelist.js:getWhitelistMiddleware]`: Reads config and `./whitelist.txt`, runs DNS lookups (`dns.promises.lookup`), mutates `whitelist`, reads `DATA_ROOT/_errors/forbidden-by-whitelist.html`, and logs warnings/info.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
