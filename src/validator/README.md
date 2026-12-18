# validator

## Overview
Structural validator for Tavern/Character Card payloads supporting V1, V2 (`chara_card_v2`), and V3 (`chara_card_v3`) specification versions.

## Interface
- `[TavernCardValidator.js:TavernCardValidator]`: Exported class constructed with `new TavernCardValidator(card)`.
- `[TavernCardValidator.js:lastValidationError]`: Getter returning `string | null` describing the last failed field or rule.
- `[TavernCardValidator.js:validate]`: Method returning `1 | 2 | 3 | false` indicating the matched spec version or validation failure.
- `[TavernCardValidator.js:validateV1]`: Method returning `boolean` for V1 cards.
- `[TavernCardValidator.js:validateV2]`: Method returning `boolean` for V2 cards.
- `[TavernCardValidator.js:validateV3]`: Method returning `boolean` for V3 cards.

## Invariants
- `[TavernCardValidator.js:validate]`: Evaluates `validateV1()`, then `validateV2()`, then `validateV3()`, returning `1`, `2`, `3`, or `false` respectively.
- `[TavernCardValidator.js:validateV1]`: Requires own properties `['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example']` on `this.card` via `Object.hasOwn`.
- `[TavernCardValidator.js:#validateSpecV2]` / `[TavernCardValidator.js:#validateSpecVersionV2]`: Requires `this.card.spec === 'chara_card_v2'` and `this.card.spec_version === '2.0'`.
- `[TavernCardValidator.js:#validateDataV2]`: Requires truthy `this.card.data` with own properties `['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions', 'alternate_greetings', 'tags', 'creator', 'character_version', 'extensions']`, `Array.isArray(data.alternate_greetings)`, `Array.isArray(data.tags)`, and `typeof data.extensions === 'object'`.
- `[TavernCardValidator.js:#validateCharacterBookV2]`: When `this.card.data.character_book` is truthy, requires own properties `['extensions', 'entries']`, `Array.isArray(characterBook.entries)`, and `typeof characterBook.extensions === 'object'`.
- `[TavernCardValidator.js:#validateSpecV3]` / `[TavernCardValidator.js:#validateSpecVersionV3]` / `[TavernCardValidator.js:#validateDataV3]`: Requires `this.card.spec === 'chara_card_v3'`, `Number(this.card.spec_version)` in `[3.0, 4.0)`, and truthy object `this.card.data`.

## Side Effects
- `[TavernCardValidator.js:constructor]`: Assigns `this.card = card` on the instance.
- `[TavernCardValidator.js:validate]`: Resets private `#lastValidationError = null` at the start of validation.
- `[TavernCardValidator.js:validateV1]` / `[TavernCardValidator.js:#validateSpecV2]` / `[TavernCardValidator.js:#validateSpecVersionV2]` / `[TavernCardValidator.js:#validateDataV2]` / `[TavernCardValidator.js:#validateCharacterBookV2]` / `[TavernCardValidator.js:#validateSpecV3]` / `[TavernCardValidator.js:#validateSpecVersionV3]` / `[TavernCardValidator.js:#validateDataV3]`: Mutates `#lastValidationError` with the failing field name or error message on validation failure.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
