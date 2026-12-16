# OniTavern

A streamlined, modernised fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern) with a cleaner UI and less legacy, built to be easy to host.

> [!NOTE]
> OniTavern works today, but it is still a work in progress. It is based on SillyTavern 1.19.1, and more legacy features will be removed over time. Check the list below before you switch from SillyTavern or install an extension written for it.

## Incompatibilities with SillyTavern

Everything listed here works in SillyTavern but not in OniTavern.

### Extensions

| Removed | Use instead |
|---|---|
| `hideChatMessage` and `unhideChatMessage` in `scripts/chats.js` | `hideChatMessageRange` |
| `formatInstructModeSystemPrompt` in `scripts/instruct-mode.js` | The system prompt as is; the function returned its input unchanged. |
| `setScenarioOverride`, `appendImageToMessage` and `getMaxContextSize` exported from `script.js` | `setCharacterSettingsOverrides`, `appendMediaToMessage` and `getMaxPromptTokens` |
| `tag_filter_type.group_member` in `scripts/tags.js` | `tag_filter_type.group_candidates_list` |
| `scripts/f-localStorage.js` (`SaveLocal`, `LoadLocal`, `LoadLocalBool`, `CheckLocal`, `ClearLocal`) | `localStorage`, or `accountStorage` from `scripts/util/AccountStorage.js` |
| The jQuery Cookie plugin (`$.cookie`, `$.removeCookie`) is no longer loaded | `document.cookie`, or bundle the plugin with your extension. |
| The "Smart Context" prompt slot for `setExtensionPrompt('chromadb', …)` | Nothing to change: the text is still sent, as an ordinary extension prompt. It no longer has its own Chat Completion slot or its own line in the prompt itemization. |

### Server plugins

A plugin that imports any of these fails to load.

| Removed | Use instead |
|---|---|
| `setConfigValue` in `src/util.js` | Nothing; it did nothing. Configuration is read-only, so set environment variables instead. |
| `makeHttp2Request` in `src/util.js` | `fetch` or `node-fetch` |
| `jsonParser` and `urlencodedParser` in `src/express-common.js` | Nothing; they did nothing. Request bodies are already parsed for every route. |
| `deleteSecret(directories, key)` in `src/endpoints/secrets.js` | `new SecretManager(directories).deleteSecret(key, null)` |
| `readSecretState(directories)` in `src/endpoints/secrets.js` | `new SecretManager(directories).getSecretState()`, which returns a list of masked secrets for each key rather than `true`/`false`. |
| `convertClaudePrompt` in `src/prompt-converters.js` | None. Claude uses the Messages API. |

### Slash commands

| Removed | Use instead |
|---|---|
| `/qrset` | `/qr-set`, `/qr-set-on` and `/qr-set-off` |

### Data and settings

- Settings saved by SillyTavern before 1.9, which stored the selected World Info as a single `world_info` value, are no longer upgraded. If your global lorebooks are not selected after switching, select them again.

## Extensions and server plugins

Most SillyTavern extensions and server plugins work unchanged. Those that use something from the list above do not.

To check one before you install it, open this repository in [Claude Code](https://claude.com/claude-code), or another coding agent that reads `AGENTS.md`, and ask:

> Check whether https://github.com/owner/extension-name is compatible with OniTavern.

The agent compares the extension's code with the list above and reports anything that would break, with what to use instead.

## SillyTavern resources

Most of SillyTavern's documentation still applies to OniTavern. Its support channels are for SillyTavern itself.

- GitHub: <https://github.com/SillyTavern/SillyTavern>
- Docs: <https://docs.sillytavern.app/>
- Discord: <https://discord.gg/sillytavern>
- Reddit: <https://reddit.com/r/SillyTavernAI>

## License

AGPL-3.0, the same as SillyTavern. See [LICENSE](LICENSE).
