# Macro Definitions (`public/scripts/macros/definitions`)

## Overview
Contains the seven built-in macro definition modules that populate `MacroRegistry` during macro system initialization. Each module registers a domain-specific set of macros covering chat message/swipe inspection, core control flow and randomness, participant/character card environment values, instruct/system-prompt templates, runtime generation/extension state, date/time formatting, and local/global variable manipulation.

## Interface
- `[chat-macros.js:registerChatMacros]`: Registers 9 `CHAT` macros (`lastMessage`, `lastMessageId`, `lastUserMessage`, `lastCharMessage`, `firstIncludedMessageId`, `firstDisplayedMessageId`, `lastSwipeId`, `currentSwipeId`, `allChatRange`).
- `[core-macros.js:ELSE_MARKER]` and `[core-macros.js:registerCoreMacros]`: Exports the `{{else}}` sentinel string `ELSE_MARKER` and registers 17 `UTILITY`/`STATE`/`RANDOM` macros (`space`, `newline`, `noop`, `trim`, `if`, `else`, `input`, `maxPrompt`/`maxPromptTokens`, `maxContext`/`maxContextTokens`, `maxResponse`/`maxResponseTokens`, `reverse`, `//` with hidden alias `comment`, `roll`, `random`, `pick`, `banned`, `outlet`).
- `[env-macros.js:registerEnvMacros]`: Registers 20 `NAMES`/`CHARACTER`/`STATE` macros (`user`, `char`, `group` with hidden alias `charIfNotGroup`, `groupNotMuted`, `notChar`, `charPrompt`, `charInstruction`, `charDescription`/`description`, `charPersonality`/`personality`, `charScenario`/`scenario`, `persona`, `mesExamplesRaw`, `mesExamples`, `charDepthPrompt`, `charCreatorNotes`/`creatorNotes`, `charFirstMessage`/`greeting`, `charVersion` with hidden aliases `version`/`char_version`, `model`, `original`, `isMobile`).
- `[instruct-macros.js:registerInstructMacros]`: Registers 19 `PROMPTS` macros (`instructStoryStringPrefix`, `instructStoryStringSuffix`, `instructUserPrefix`/`instructInput`, `instructUserSuffix`, `instructAssistantPrefix`/`instructOutput`, `instructAssistantSuffix`/`instructSeparator`, `instructSystemPrefix`, `instructSystemSuffix`, `instructFirstAssistantPrefix`/`instructFirstOutputPrefix`, `instructLastAssistantPrefix`/`instructLastOutputPrefix`, `instructStop`, `instructUserFiller`, `instructSystemInstructionPrefix`, `instructFirstUserPrefix`/`instructFirstInput`, `instructLastUserPrefix`/`instructLastInput`, `defaultSystemPrompt`/`instructSystem`/`instructSystemPrompt`, `systemPrompt`, `exampleSeparator`/`chatSeparator`, `chatStart`).
- `[state-macros.js:registerStateMacros]`: Registers 2 `STATE` macros (`lastGenerationType`, `hasExtension`).
- `[time-macros.js:registerTimeMacros]`: Registers 8 `TIME` macros (`time`, `date`, `weekday`, `isotime`, `isodate`, `datetimeformat`, `idleDuration` with hidden alias `idle_duration`, `timeDiff`).
- `[variable-macros.js:registerVariableMacros]`: Registers 18 `VARIABLE` macros for local (`setvar`, `addvar`, `incvar`, `decvar`, `getvar`, `hasvar`/`varexists`, `deletevar`/`flushvar`, `setvarkey`/`setvarindex`, `getvarkey`/`getvarindex`) and global (`setglobalvar`, `addglobalvar`, `incglobalvar`, `decglobalvar`, `getglobalvar`, `hasglobalvar`/`globalvarexists`, `deleteglobalvar`/`flushglobalvar`, `setglobalvarkey`/`setglobalvarindex`, `getglobalvarkey`/`getglobalvarindex`) stores.

## Invariants
- `[chat-macros.js:getLastMessageId]`: Excludes in-progress swipes (`message.swipes && message.swipe_id >= message.swipes.length`) by default; `getLastSwipeId` and `getCurrentSwipeId` explicitly disable this exclusion.
- `[core-macros.js:registerCoreMacros]` (`if`) and `[core-macros.js:splitOnTopLevelElse]`: `if` uses `delayArgResolution: true`, parses scoped blocks via `MacroParser`/`MacroCstWalker` to split on the first top-level `{{else}}`, evaluates only the selected branch, supports `!` inversion, `.var`/`$var` shorthand conditions, and 0-required-arg registered macro conditions, and trims output unless `flags.preserveWhitespace` is set.
- `[core-macros.js:registerCoreMacros]` (`roll`, `random`, `pick`): `roll` converts digit-only formulas (`^\d+$`) to `1d<formula>` and warns/returns `''` on invalid formulas; single-argument `random`/`pick` splits on `::` or unescaped `,`; `pick` seeds `seedrandom` deterministically from `[getChatIdHash(), env.contentHash, globalOffset, chat_metadata.pick_reroll_seed]`.
- `[env-macros.js:registerEnvMacros]`: `mesExamples` applies instruct formatting only when `power_user?.instruct?.enabled && main_api !== 'openai'`; `charFirstMessage` maps index `0` to `env.character.firstMessage` and `i >= 1` to `env.character.alternateGreetings[i - 1] ?? ''`; `original` returns `''` if `env.functions.original` is not a function.
- `[instruct-macros.js:registerInstructMacros]`: `instruct*` macros return `''` when `!power_user.instruct.enabled`; `defaultSystemPrompt` and `systemPrompt` return `''` when `!power_user.sysprompt.enabled`; `systemPrompt` prefers `env.character.charPrompt` when `power_user.prefer_character_prompt` is enabled.
- `[state-macros.js:ensureLastGenerationTypeTracking]`: Attaches `eventSource` listeners once (guarded by `lastGenerationTypeTrackingInitialized` and `try/catch`), ignoring `isDryRun` generations and resetting on `CHAT_CHANGED`.
- `[time-macros.js:registerTimeMacros]`: `time` requires `/^UTC([+-]\d+)$/` for explicit offsets, falling back to local `moment().format('LT')`; `getTimeSinceLastMessage` returns `'just now'` if no matching prior user message with `send_date` exists.
- `[variable-macros.js:registerVariableMacros]`: Captures `SillyTavern.getContext()` once at registration time; mutating-only macros return `''`, `has*` macros return `'true'`/`'false'`, and `inc*`/`dec*`/`get*` pass values through `normalize()`.

## Side Effects
- All `register*Macros` functions mutate `MacroRegistry` by registering macro definitions and aliases.
- `[chat-macros.js:getFirstDisplayedMessageId]` and `[core-macros.js:registerCoreMacros]` (`input`): Read DOM elements (`#chat .mes`, `#send_textarea`).
- `[core-macros.js:registerCoreMacros]` (`banned`), `[core-macros.js:getChatIdHash]`: Mutate `textgenerationwebui_banned_in_macros` (when `main_api === 'textgenerationwebui'`) and cache `chat_metadata.chat_id_hash`.
- `[env-macros.js:registerEnvMacros]` (`original`, `isMobile`) and `[instruct-macros.js:registerInstructMacros]`: Invoke `env.functions.original()` / `isMobile()` and read `power_user` / `main_api`.
- `[state-macros.js:ensureLastGenerationTypeTracking]`: Mutates module-level tracking variables and attaches persistent `eventSource` listeners for `GENERATION_STARTED` and `CHAT_CHANGED`.
- `[variable-macros.js:registerVariableMacros]`: Calls `SillyTavern.getContext()` on registration and mutates `ctx.variables.local` / `ctx.variables.global` when variable-writing macros run.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
