# types

## Overview
TypeScript declaration files defining schemas for Backyard AI Archive Format (BYAF) packages and SillyTavern Character Card v2 (`chara_card_v2`) specifications.

## Interface
- `[byaf.d.ts:ByafLoreItem]`: Type `{ key: string; value: string }`.
- `[byaf.d.ts:ByafCharacterImage]`: Type `{ path: string; label: string }`.
- `[byaf.d.ts:ByafExampleMessage]`: Type `{ characterID: string; text: string }`.
- `[byaf.d.ts:ByafCharacter]`: Character definition type (`schemaVersion`, `id`, `name`, `displayName`, `isNSFW`, `persona`, `createdAt`, `updatedAt`, `loreItems: Array<ByafLoreItem>`, `images: Array<ByafCharacterImage>`).
- `[byaf.d.ts:ByafManifest]`: Archive manifest type (`schemaVersion`, `createdAt`, `characters: string[]`, `scenarios: string[]`, optional `author?: { name: string; backyardURL: string }`).
- `[byaf.d.ts:ByafAiMessage]` / `[byaf.d.ts:ByafHumanMessage]`: Message union members (`outputs` array on AI messages; `text`, `createdAt`, `updatedAt` on human messages).
- `[byaf.d.ts:ByafScenario]`: Scenario configuration and conversation history type (`schemaVersion`, optional `title`, `model`, `backgroundImage`, sampling parameters, `formattingInstructions`, `exampleMessages`, `canDeleteExampleMessages`, `firstMessages`, `narrative`, `promptTemplate`, `grammar`, `messages: Array<ByafAiMessage | ByafHumanMessage>`).
- `[byaf.d.ts:ByafChatBackground]`: Type `{ name: string; data: Buffer; paths: string[] }`.
- `[byaf.d.ts:ByafParseResult]`: Parser output type (`card: TavernCardV2`, `images`, `scenarios: Partial<ByafScenario>[]`, `chatBackgrounds: Array<ByafChatBackground>`, `character: ByafCharacter`).
- `[spec-v2.d.ts:TavernCardV2]`: Character Card v2 envelope (`spec`, `spec_version`, `data` with character fields, optional `character_book?: CharacterBook`, `tags`, `creator`, `character_version`, `extensions`).
- `[spec-v2.d.ts:CharacterBook]` / `[spec-v2.d.ts:CharacterBookEntry]`: Embedded lorebook container and entry types (`keys`, `content`, `extensions`, `enabled`, `insertion_order`, optional `case_sensitive`, `name`, `priority`, `id`, `comment`, `selective`, `secondary_keys`, `constant`, `position`).

## Invariants
- `[byaf.d.ts:ByafCharacter]` / `[byaf.d.ts:ByafManifest]` / `[byaf.d.ts:ByafScenario]`: `schemaVersion` is constrained to literal `1`.
- `[byaf.d.ts:ByafScenario]`: `promptTemplate` is restricted to `"general" | "ChatML" | "Llama3" | "Gemma2" | "CommandR" | "MistralInstruct" | null`.
- `[byaf.d.ts:ByafAiMessage]` / `[byaf.d.ts:ByafHumanMessage]`: `type` is constrained to literal `"ai"` and `"human"` respectively.
- `[spec-v2.d.ts:TavernCardV2]`: `spec` is literal `'chara_card_v2'` and `spec_version` is literal `'2.0'`.
- `[spec-v2.d.ts:CharacterBookEntry]`: Optional `position` is restricted to `'before_char' | 'after_char'`.

## Side Effects
- None

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
