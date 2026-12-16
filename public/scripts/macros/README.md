# Macros (`public/scripts/macros`)

## Overview
Provides the top-level facade and bootstrap entry point for SillyTavern's Chevrotain-based macro subsystem. It exposes the unified `macros` runtime/registration facade, re-exports macro category/value-type enums and JSDoc contracts, and coordinates startup registration across the built-in macro definitions and the macro evaluation engine.

## Interface
- `[macro-system.js:macros]`: Exported facade object bundling engine singletons (`engine`, `registry`, `envBuilder`, `lexer`, `parser`, `cstWalker`), enum references (`category`, `valueType`), and bound registration helpers (`register`, `registerAlias`).
- `[macro-system.js:MacroCategory]` and `[macro-system.js:MacroValueType]`: Re-exported enums from `./engine/MacroRegistry.js` for macro categorization and argument/return typing.
- `[macro-system.js:initRegisterMacros]`: Exported initialization function `initRegisterMacros()` that registers all built-in macro groups (`core`, `env`, `state`, `chat`, `time`, `variable`, `instruct`) onto `MacroRegistry`.
- `[macro-system.js:JSDocTypedefs]`: Re-exported JSDoc typedefs (`MacroDefinitionOptions`, `MacroDefinition`, `MacroUnnamedArgDef`, `MacroListSpec`, `MacroHandler`, `MacroExecutionContext`, `CstNode`, `MacroEnv`, `MacroEnvNames`, `MacroEnvCharacter`, `MacroEnvSystem`, `MacroEnvFunctions`).
- `./definitions/README.md`: Built-in macro definition modules (`chat-macros.js`, `core-macros.js`, `env-macros.js`, `instruct-macros.js`, `state-macros.js`, `time-macros.js`, `variable-macros.js`) populating `MacroRegistry`.
- `./engine/README.md`: Core Chevrotain lexer/parser/CST evaluation pipeline, `MacroRegistry`, `MacroEnvBuilder`, `MacroFlags`, `MacroDiagnostics`, and `MacroBrowser`.

## Invariants
- `[macro-system.js:initRegisterMacros]`: Registers built-in macro groups in deterministic order (`registerCoreMacros`, `registerEnvMacros`, `registerStateMacros`, `registerChatMacros`, `registerTimeMacros`, `registerVariableMacros`, `registerInstructMacros`); intended to be called once at startup (contains no internal idempotency guard).
- `[macro-system.js:macros]`: Binds `macros.register` and `macros.registerAlias` to `MacroRegistry` so destructuring callers retain the `MacroRegistry` `this` context.
- `[macro-system.js:macros]`: Sibling utilities in `./engine/` (`MacroFlags`, `MacroDiagnostics`, `MacroBrowser`) and `./definitions/` (`ELSE_MARKER`) are not re-exported by `macro-system.js` and are imported directly from their respective modules when needed.

## Side Effects
- `[macro-system.js:initRegisterMacros]`: Mutates the `MacroRegistry` singleton by registering all built-in macros and aliases and triggers registrar initialization side effects (such as `eventSource` listener setup in `registerStateMacros()`).
- `[macro-system.js:macros]`: Importing `macro-system.js` initializes the underlying `MacroEngine`, `MacroRegistry`, `MacroEnvBuilder`, `MacroLexer`, `MacroParser`, and `MacroCstWalker` singletons from `./engine/`.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
