# Incompatibilities with SillyTavern

Everything listed here works in SillyTavern 1.19.1 but not in OniTavern. Each entry names what to use instead.

## Extensions

| Removed | Use instead |
|---|---|
| `hideChatMessage` and `unhideChatMessage` in `scripts/chats.js` | `hideChatMessageRange` |
| `formatInstructModeSystemPrompt` in `scripts/instruct-mode.js` | The system prompt as is; the function returned its input unchanged. |
| `setScenarioOverride`, `appendImageToMessage` and `getMaxContextSize` exported from `script.js` | `setCharacterSettingsOverrides`, `appendMediaToMessage` and `getMaxPromptTokens` |
| `tag_filter_type.group_member` in `scripts/tags.js` | `tag_filter_type.group_candidates_list` |
| `scripts/f-localStorage.js` (`SaveLocal`, `LoadLocal`, `LoadLocalBool`, `CheckLocal`, `ClearLocal`) | `localStorage`, or `accountStorage` from `scripts/util/AccountStorage.js` |
| The jQuery Cookie plugin (`$.cookie`, `$.removeCookie`) is no longer loaded | `document.cookie`, or bundle the plugin with your extension. |
| The "Smart Context" prompt slot for `setExtensionPrompt('chromadb', …)` | Nothing, in most cases. In Chat Completion the text is now handled like any other extension prompt: its position (before the prompt, in the prompt, or injected at a chat depth), role and filter all apply, and it no longer has its own slot or its own line in the prompt itemization. |

## Server plugins

A plugin that imports any of these fails to load.

| Removed | Use instead |
|---|---|
| `setConfigValue` in `src/util.js` | Nothing; it did nothing. Configuration is read-only, so set environment variables instead. |
| `makeHttp2Request` in `src/util.js` | `fetch` or `node-fetch`, or `node:http2` if you need HTTP/2 |
| `jsonParser` and `urlencodedParser` in `src/express-common.js` | Nothing; they did nothing. Request bodies are already parsed for every route. |
| `deleteSecret(directories, key)` in `src/endpoints/secrets.js` | `new SecretManager(directories).deleteSecret(key, null)` |
| `readSecretState(directories)` in `src/endpoints/secrets.js` | `new SecretManager(directories).getSecretState()`, which returns, for each key, a list of masked secrets or `null` rather than `true`/`false`. |
| `convertClaudePrompt` in `src/prompt-converters.js` | None. Claude uses the Messages API. |

## Slash commands

| Removed | Use instead |
|---|---|
| `/qrset` | `/qr-set`, `/qr-set-on` and `/qr-set-off` |

## Data and settings

- Settings saved by SillyTavern before 1.9, which stored the selected World Info as a single `world_info` value, are no longer upgraded. If your global lorebooks are not selected after switching, select them again.

## Hosting

- Docker Compose builds the image from this repository as `onitavern:latest` instead of pulling SillyTavern's image, and the service and container are named `onitavern` instead of `sillytavern`. If you are switching from SillyTavern's Compose setup, stop and remove the old container first (`docker rm -f sillytavern`) so the new one can use port 8000, and use `onitavern` in your `docker compose` commands.
