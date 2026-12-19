---
name: st-generation
description: Change how SillyTavern builds prompts and talks to AI APIs. Use for Generate(), Prompt Manager, context and instruct templates, presets, Connection Profiles, Chat Completion or Text Completion settings, model lists, streaming, reasoning, tool calls, prompt converters, and existing provider support. Not for adding a new named provider, which is an extension.
---

# Generation and API connections

**Adding a new provider?** Stop. Named providers are extensions. Read [Integrating an External Provider](https://docs.sillytavern.app/for-contributors/provider-integrations/). This skill is for SillyTavern's own generation code and for providers it already supports.

No API has priority. Think in capabilities, such as "supports reasoning", and not in provider names. A setting for one provider is accepted only if it cannot be expressed in a way that others can use too.

## The path of a message

1. **Trigger:** the send button, a swipe, a slash command, a group (`public/scripts/group-chats.js`), an extension, or a background request.
2. **`Generate()`** in `public/script.js` collects the chat, runs regex scripts and interceptors, and gets World Info and extension prompts.
3. **Building the prompt** splits by API:
   - Chat Completion: `prepareOpenAIMessages()` in `public/scripts/openai.js` with `PromptManager.js`, then `createGenerationParameters()`.
   - Text Completion: the story string and instruct mode (`instruct-mode.js`), then `textgen-settings.js`. NovelAI, KoboldAI and Horde have their own files.
4. **The server** (`src/endpoints/backends/`) adds the key, and `src/prompt-converters.js` converts messages for providers with their own format.
5. **The answer** comes back streamed (`StreamingProcessor`) or complete. `cleanUpMessage()`, `saveReply()` and `reasoning.js` finish it. With tool calls, `Generate()` runs again.

## Changing `Generate()`

It is more than 1300 lines, every feature runs through it, and most of its order matters. Very small changes have broken swipes, groups or continues before.

- First ask if you need to change it. These already run in it: `GENERATION_STARTED`, `GENERATION_AFTER_COMMANDS`, `GENERATE_BEFORE_COMBINE_PROMPTS`, `GENERATE_AFTER_COMBINE_PROMPTS`, `CHAT_COMPLETION_PROMPT_READY`, `GENERATE_AFTER_DATA`, the interceptors, and `setExtensionPrompt()`.
- Put new logic in its own function, and add only the call.
- A reply can be written by another connection than the selected one (`connection` in `Generate()`, built by `generation-connection.js`). Read settings, the tokenizer and the API from `connection`, not from `oai_settings` or `main_api`.
- Do not restructure it on the side. Do not move existing steps.
- A **dry run** builds the prompt to count tokens. It must not change the chat, send anything, use up timed effects or start interceptors.
- Every early exit has to release the interface with `unblockGeneration(type)`.
- `coreChat` is a copy made for the prompt, but only of the top level. Changing `extra` inside it changes the saved chat.
- Explain in the pull request why it has to be done there, and which types you tested.

Test this table. Streaming on and off each:

| | Solo | Group |
| --- | --- | --- |
| Send, regenerate | | |
| Swipe, with and without existing swipes | | |
| Continue, also twice | | |
| Impersonate | | |
| Background: `/gen`, `/genraw`, Summarize | | |
| Stop halfway | | |

Do it for one Chat Completion and one Text Completion connection. List in the pull request what you could not test.

## Add or change a Chat Completion setting

- [ ] `default_settings` and `settingsToUpdate` in `openai.js`. The second one is what puts it into presets. Its last value marks connection settings
- [ ] the control in `public/index.html`, translated, with its handler in `openai.js`. The `data-source` attribute shows it only for some sources
- [ ] `createGenerationParameters()`
- [ ] the server: `/generate` and the functions for providers with their own request, in `src/endpoints/backends/chat-completions.js`. Many of them build the request body field by field, so a new field is dropped until you add it
- [ ] old presets and settings without the field
- [ ] Connection Profiles, if it belongs to the connection (`public/scripts/extensions/connection-manager/`)
- [ ] background requests: `ChatCompletionService` in `custom-request.js`

Text Completion settings need the same care in `textgen-settings.js` and `src/endpoints/backends/text-completions.js`. Backends accept different fields, so do not send a field to one that rejects it.

## Models and existing providers

- If the API lists its models, load the list. Do not add names by hand.
- If a list is kept by hand, follow the last pull request that added a model there. Context size, image support, reasoning and tokenizer are often decided in separate places. Search for the name of a neighbouring model.
- Match model families carefully. A loose pattern also catches models that come later.
- Check the provider's current documentation and link it. Do not trust memory for names, limits or parameters.
- If possible, try it with the real API and say so. Never put a key or a full request into the pull request.

## Reasoning, streaming and tools

- Turn provider formats into one common shape where the response is read: `extractReasoningFromData()` in `reasoning.js`, `getStreamingReply()` in `openai.js`. Do not check for providers in the display code.
- Streaming and non-streaming parse the answer in different functions. Change both.
- Reasoning, its signature and tool calls are stored per swipe. Test swiping back and forth, and reloading the chat.

## Check

- Unit tests for converters and parsers: see `tests/prompt-converters.test.js` and `tests/sse-stream.test.js`.
- Compare the prompt before and after your change for an unrelated setup. It has to be identical. The browser console and the prompt itemization on a message show what was sent.
- Update `Usage/API_Connections/` or `Usage/Prompts/` in the docs if they describe it.
