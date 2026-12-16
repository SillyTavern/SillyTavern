# OniTavern

A streamlined, modernised fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern) with a cleaner UI and less legacy, built to be easy to host.

> [!NOTE]
> OniTavern works today, but it is still a work in progress. It is based on SillyTavern 1.19.1, and more legacy features will be removed over time. Check the incompatibilities below before you switch from SillyTavern or install an extension written for it.

## Incompatibilities with SillyTavern

- Some deprecated functions that extensions and server plugins could use are gone, so a few older extensions and plugins may not work.
- The deprecated `/qrset` slash command is gone.
- Settings saved by SillyTavern before 1.9 are no longer upgraded.
- The Docker Compose service and container are named `onitavern`, and the image is built from this repository.

See [the full list](.github/INCOMPATIBILITIES.md) for every removed item and what to use instead.

## Extensions and server plugins

Most SillyTavern extensions and server plugins work unchanged. Those that use something on the full list of incompatibilities do not.

To check one before you install it, open this repository in [Claude Code](https://claude.com/claude-code), or another coding agent that reads `AGENTS.md`, and ask:

> Check whether https://github.com/owner/extension-name is compatible with OniTavern.

The agent compares the extension's code with [the full list of incompatibilities](.github/INCOMPATIBILITIES.md) and reports anything that would break, with what to use instead.

## SillyTavern resources

Most of SillyTavern's documentation still applies to OniTavern. Its support channels are for SillyTavern itself.

- GitHub: <https://github.com/SillyTavern/SillyTavern>
- Docs: <https://docs.sillytavern.app/>
- Discord: <https://discord.gg/sillytavern>
- Reddit: <https://reddit.com/r/SillyTavernAI>

## License

AGPL-3.0, the same as SillyTavern. See [LICENSE](LICENSE).
