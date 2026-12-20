---
name: st-writing-extensions
description: Write or change a SillyTavern UI extension, built-in or third-party. Use for manifest.json, lifecycle hooks, getContext(), extension settings and stored data, events, prompt interceptors, prompt injection, templates, function tools, or generating text from an extension. Not for Node.js server plugins.
---

# Writing SillyTavern extensions

Read [the extensions guide](../../../public/scripts/extensions/AGENTS.md) first. It explains the difference between a built-in extension and your own.

The full reference is [Writing UI Extensions](https://docs.sillytavern.app/for-contributors/writing-extensions/), with examples for every API named here. If you have a local checkout of SillyTavern-Docs, read `For_Contributors/Writing-Extensions.md`. When docs and code disagree, the code wins.

| Question | Look in |
| --- | --- |
| What can I use? | `public/scripts/st-context.js`, `getContext()` |
| How are extensions loaded, hooked and intercepted? | `public/scripts/extensions.js` |
| Which events exist, and with which arguments? | `public/scripts/events.js`, then search for the `emit` call |
| What types are there? | `public/global.d.ts` |
| Adding a named chat provider | [Provider Integrations](https://docs.sillytavern.app/for-contributors/provider-integrations/) and [Extension-ProviderExample](https://github.com/SillyTavern/Extension-ProviderExample) |

## Shape of an extension

```json
{
    "display_name": "My Extension",
    "js": "index.js",
    "css": "style.css",
    "author": "Your name",
    "version": "1.0.0",
    "minimum_client_version": "1.18.0",
    "hooks": { "activate": "onActivate", "clean": "onClean" }
}
```

```js
const MODULE_NAME = 'my_extension';
const defaultSettings = Object.freeze({ enabled: true });

function getSettings() {
    const { extensionSettings } = SillyTavern.getContext();
    extensionSettings[MODULE_NAME] = { ...structuredClone(defaultSettings), ...extensionSettings[MODULE_NAME] };
    return extensionSettings[MODULE_NAME];
}

async function onMessageReceived(messageId) {
    if (!getSettings().enabled) return;
    const message = SillyTavern.getContext().chat[messageId];
    // ...
}

export function onActivate() {
    const { eventSource, eventTypes } = SillyTavern.getContext();
    getSettings();
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessageReceived);
}

export function onClean() {
    const { extensionSettings, saveSettingsDebounced } = SillyTavern.getContext();
    delete extensionSettings[MODULE_NAME];
    saveSettingsDebounced();
}
```

## Rules that save trouble

**Start-up**
- Do the setup in the `activate` hook, not at the top level of the module. Make it safe to run twice.
- Turning an extension off or on takes effect when the page reloads, so listeners do not have to be removed by hand. Use the `disable` hook for things that would stay behind after a reload.
- Hooks are exported functions, get no arguments, and have 5 seconds. Put slow work behind the `APP_READY` event and do not make it wait for you.
- Set `minimum_client_version` to the first version that has the functions you use.
- `dependencies` names other extensions. `requires` and `optional` are for the old Extras server.

**Context**
- Call `SillyTavern.getContext()` when you need it. Do not keep `chat`, `chatMetadata`, `characterId` or `groupId` from an earlier call; they change with the chat.
- Prefer the context over importing core modules. Grouped members such as `chatInput`, `swipe`, `variables`, `macros` and `loader` are the current style. Avoid members marked `@deprecated`.
- `characterId` is a position in a list, and it is `undefined` in groups. Handle groups.

**Storage**

| Data | Where |
| --- | --- |
| Small settings | `extensionSettings[MODULE_NAME]` with `saveSettingsDebounced()` |
| State of one chat | `chatMetadata[MODULE_NAME]` with `saveMetadata()` |
| Data of one message or swipe | `message.extra[MODULE_NAME]` with `saveChat()` |
| Data that belongs on the character card | `writeExtensionField()`; the value `constants.unset` removes it |
| Data that belongs to a preset | `getPresetManager().writePresetExtensionField()` |
| Anything large, or shared between devices | a file, see below |
| A cache for this browser only | `SillyTavern.libs.localforage` |

Files: send `POST /api/files/upload` with `{ name, data }`, where `data` is Base64, using `getRequestHeaders()`. The answer is `{ path }`, and you can fetch it from there. Names are flat: letters, digits, `_`, `-` and `.` only. There is no list route, so keep a small index of your files in your settings. `/api/files/verify` and `/api/files/delete` complete the set.

Never store API keys in settings. Every extension can read them. Use `providerRequests`, or a server plugin.

**Changing the prompt.** Use the lightest way that fits:
1. Add text: `setExtensionPrompt(key, value, position, depth, scan, role)`. Set it to `''` to remove it.
2. A placeholder users put in their own prompts: register a macro, see [st-macros](../st-macros/SKILL.md).
3. Change the messages that are sent: a `generate_interceptor`. It is the name of a function on `globalThis`, not an export. It gets `(chat, contextSize, abort, type)` and does not run on dry runs. Replace a message with an edited copy instead of changing it. Parts of it, such as `extra`, are shared with the saved chat.
4. Change the final request: `CHAT_COMPLETION_PROMPT_READY`, `GENERATE_AFTER_COMBINE_PROMPTS` and similar events. They depend on the API, so cover both Chat and Text Completion.

**Generating text.** `generateQuietPrompt()` uses the current chat. `generateRaw()` uses only what you pass. Both work with every API. `ConnectionManagerRequestService` uses a Connection Profile the user picks, for Chat Completion and Text Completion. Do not call a provider route directly.

**Interface**
- **Read [st-ui-text](../st-ui-text/SKILL.md) before you write any visible text**, even one tooltip or toast.
- Put markup into templates: `renderExtensionTemplateAsync('third-party/My-Extension', 'settings')`. Settings go to `#extensions_settings` or `#extensions_settings2`.
- Escape everything that comes from users, characters or models.
- Translate with `t` and `data-i18n`, and ship languages through `i18n` in the manifest.
- Use `interactable` on clickable elements. See [the frontend guide](../../../public/AGENTS.md#keyboard-support).

**Automation.** Give useful actions a slash command, so people can use them in scripts. See [st-stscript](../st-stscript/SKILL.md).

## When something is missing

Do not patch core functions or watch the DOM to guess a state. A missing event, hook, context function or translation is a good reason for a small change in the core, and we like to get those.

Tell the person what is missing and offer to prepare it: in their fork, on a branch of its own, for them to read and try. Open the pull request only after they say yes. The steps are in [When something is missing](../../../AGENTS.md#when-something-is-missing-help-to-add-it).

The extension should also work without it for now. Check that the new part exists before you use it, and raise `minimum_client_version` only when you cannot do without it.

## Check

- Reload with the extension enabled, disabled, and with empty settings.
- Switch between chats, characters and a group while it is active.
- Try one Chat Completion and one Text Completion connection if it touches prompts or generation.
- The browser console is free of new errors.
- The "Clean extension data" button removes what you stored. Say so if something cannot be removed.

## Get it listed

Describe the extension in a `listing.json` and name this file as `listing` in the manifest. The extension library then shows what it does, how to start, and what it can access. Users see these texts in the interface, so write them with the rules of [st-ui-text](../st-ui-text/SKILL.md). Answer the six questions from the code, and leave out what you do not know. The format is in [Extension Listings](https://docs.sillytavern.app/for-contributors/extension-listings/).

A finished extension can be added to the official list, which people install from the extension library inside SillyTavern. If your extension meets the [submission rules](https://github.com/SillyTavern/SillyTavern-Content#extension-submissions), suggest this to its author and open a pull request there when they agree. Read the rules at that time; they can change. An extension does not have to be listed to be shared. A link to its repository is enough to install it.
