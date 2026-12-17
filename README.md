# OniTavern

A streamlined, modernised, API-first fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern) with a cleaner UI and less legacy, built to be easy to host.

> [!NOTE]
> OniTavern works today, but it is still a work in progress. It is based on SillyTavern 1.19.1, and more legacy features will be removed over time. Check the incompatibilities below before you switch from SillyTavern or install an extension written for it.

## Requirements

- [Node.js](https://nodejs.org/) 24 or newer, which includes npm. Bun and Deno are not supported.
- [Git](https://git-scm.com/), to install and update extensions and server plugins.

Then run `./start.sh` on Linux or macOS, or `Start.bat` on Windows.

With Docker you need neither: run `docker compose up` in the `docker` folder.

## Incompatibilities with SillyTavern

- AI Horde, NovelAI, KoboldAI Classic and the SillyTavern Extras API are no longer supported. Saved settings that use them switch to a supported API when they load, and extensions that need Extras API modules do not load.
- Text Completion is gone; OniTavern only uses Chat Completion. Saved Text Completion settings, keys and connection profiles switch to the Chat Completion source that reaches the same server, usually the Custom (OpenAI-compatible) source. Text Completion presets, samplers, CFG and banned tokens are no longer used.
- The context template, instruct template and system prompt of the Advanced Formatting panel are gone, with their slash commands. Their macros, such as `{{systemPrompt}}` and `{{chatStart}}`, now return an empty string, also in Chat Completion prompts.
- Some deprecated functions that extensions and server plugins could use are gone, so a few older extensions and plugins may not work.
- The deprecated `/qrset` slash command is gone.
- Settings saved by SillyTavern before 1.9 are no longer upgraded.
- The Docker Compose service and container are named `onitavern`, and the image is built from this repository.
- Node.js 24.15 or newer is required, and the Bun and Deno start scripts are gone.
- The Electron desktop wrapper is gone.
- A few npm packages that server plugins could import from OniTavern's dependencies are no longer installed, or are installed at a new major version. The Chevrotain parser library that extensions get from `SillyTavern.libs` is also at a new major version.
- Git no longer sees `GIT_*` environment variables when it installs or updates extensions and plugins; set those options in your Git configuration.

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

## License and credits

AGPL-3.0, the same as SillyTavern. See [LICENSE](LICENSE).

* [SillyTavern](https://github.com/SillyTavern/SillyTavern) by [its contributors](https://github.com/SillyTavern/SillyTavern/graphs/contributors): AGPL-3.0 License
* [TavernAI](https://github.com/TavernAI/TavernAI-v1) 1.2.8 by Humi: MIT License
* Portions of CncAnon's TavernAITurbo mod used with permission
* Visual Novel Mode inspired by the work of PepperTaco (<https://github.com/peppertaco/Tavern/>)
* Noto Sans font by Google (OFL license)
* Lexer/Parser by Chevrotain (Apache-2.0 license) <https://github.com/chevrotain/chevrotain>
* Icon theme by Font Awesome <https://fontawesome.com> (Icons: CC BY 4.0, Fonts: SIL OFL 1.1, Code: MIT License)
* Default content by @OtisAlejandro (Seraphina character and lorebook) and @kallmeflocc (10K Discord Users Celebratory Background)
* Docker guide by [@mrguymiah](https://github.com/mrguymiah) and [@Bronya-Rand](https://github.com/Bronya-Rand)
* kokoro-js library by [@hexgrad](https://github.com/hexgrad) (Apache-2.0 License)
