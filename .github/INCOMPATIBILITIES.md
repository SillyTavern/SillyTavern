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
| The "Smart Context" prompt slot for `setExtensionPrompt('chromadb', …)` | Nothing to change: the text is still sent, as an ordinary extension prompt. It no longer has its own Chat Completion slot or its own line in the prompt itemization. |

## Server plugins

A plugin that imports any of these fails to load.

| Removed | Use instead |
|---|---|
| `setConfigValue` in `src/util.js` | Nothing; it did nothing. Configuration is read-only, so set environment variables instead. |
| `makeHttp2Request` in `src/util.js` | `fetch` or `node-fetch` |
| `jsonParser` and `urlencodedParser` in `src/express-common.js` | Nothing; they did nothing. Request bodies are already parsed for every route. |
| `deleteSecret(directories, key)` in `src/endpoints/secrets.js` | `new SecretManager(directories).deleteSecret(key, null)` |
| `readSecretState(directories)` in `src/endpoints/secrets.js` | `new SecretManager(directories).getSecretState()`, which returns a list of masked secrets for each key rather than `true`/`false`. |
| `convertClaudePrompt` in `src/prompt-converters.js` | None. Claude uses the Messages API. |

## Slash commands

| Removed | Use instead |
|---|---|
| `/qrset` | `/qr-set`, `/qr-set-on` and `/qr-set-off` |

## Data and settings

- Settings saved by SillyTavern before 1.9, which stored the selected World Info as a single `world_info` value, are no longer upgraded. If your global lorebooks are not selected after switching, select them again.
