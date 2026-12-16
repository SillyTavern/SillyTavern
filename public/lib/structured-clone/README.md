# Structured Clone (`public/lib/structured-clone`)

## Overview
Vendored copy of `@ungap/structured-clone` (ISC licensed, `[LICENSE:1-15]`) providing an ES-module structured-clone serializer/deserializer, a `structuredClone` wrapper with optional `json`/`lossy` modes, cycle-aware JSON `parse`/`stringify` helpers, and a conditional `globalThis.structuredClone` monkey-patch for environments lacking native `structuredClone`.

## Interface
- `[index.js:default]` - Default-exported `structuredClone(any, options)` wrapper returning a deep clone; delegates to native `structuredClone(any)` when available and neither `'json'` nor `'lossy'` is in `options`, otherwise runs `deserialize(serialize(any, options))`.
- `[index.js:serialize]` - Re-exported `[serialize.js:serialize]`: `serialize(value, {json, lossy} = {})` encoding a JS value graph into a flat `Record[]` tuple array (`[typeTag, value]`).
- `[index.js:deserialize]` - Re-exported `[deserialize.js:deserialize]`: `deserialize(serialized)` reconstructing a JS value graph starting at root index `0`.
- `[index.js:Record]`, `[serialize.js:Record]`, `[deserialize.js:Record]` - `@typedef {Array<string,any>} Record` representing a serialized node entry.
- `[json.js:parse]` - `parse(str)` decoding a serialized JSON string via `deserialize(JSON.parse(str))`.
- `[json.js:stringify]` - `stringify(any)` encoding a value graph via `JSON.stringify(serialize(any, {json: true, lossy: true}))`.
- `[types.js:VOID]`, `[types.js:PRIMITIVE]`, `[types.js:ARRAY]`, `[types.js:OBJECT]`, `[types.js:DATE]`, `[types.js:REGEXP]`, `[types.js:MAP]`, `[types.js:SET]`, `[types.js:ERROR]`, `[types.js:BIGINT]` - Integer type-tag constants (`-1` through `8`) shared between `[serialize.js:serializer]` and `[deserialize.js:deserializer]`.
- `[monkey-patch.js:1-6]` - Side-effect-only entry module importing `[index.js:default]` and installing `globalThis.structuredClone` when missing.

## Invariants
- **Strict vs. lossy/JSON mode**: `[serialize.js:serialize]` computes `strict = !(json || lossy)`. In strict mode, encountering `function` or `symbol` values throws `TypeError('unable to serialize ' + type)` (`[serialize.js:typeOf]`, `[serialize.js:serializer]`). When `lossy` or `json` is truthy (`[serialize.js:shouldSkip]`), object properties, `Set` entries, and `Map` entries with a skipped key or value are omitted, while top-level or `Array` `function`/`symbol` values serialize as `null`.
- **JSON `toJSON` hook**: When `json` is truthy and `'toJSON' in value` for an `OBJECT`, `[serialize.js:serializer]` invokes `value.toJSON()` before caching `value` in the reference map.
- **Cycle and shared-reference preservation**: `[serialize.js:serializer]` and `[deserialize.js:deserializer]` both use a `Map` (`$`) mapping objects/indices before recursing into `ARRAY`, `OBJECT`, `MAP`, and `SET` children, preserving cyclic and shared references and always anchoring the root at index `0`.
- **Supported types and constructor lookup**: Primitives (`boolean`, `number`, `string`, `null`, `undefined`, `bigint`), boxed `Boolean`/`Number`/`String`/`BigInt`, `Array`, `*Array` typed arrays (`asString.includes('Array')`), plain `Object` (own enumerable string keys only), `Date`, `RegExp` (without `lastIndex`), `Map`, `Set`, and `Error` (`asString.includes('Error')`, name and message only) are supported (`[serialize.js:typeOf]`). `[deserialize.js:deserializer]` resolves `Error`, typed array, and boxed primitive constructors from `env = typeof self === 'object' ? self : globalThis` (`[deserialize.js:env]`), so custom subclasses absent from `env` cannot be revived. `ArrayBuffer`, `SharedArrayBuffer`, and `DataView` fall into `OBJECT` and lose buffer contents; `Date` calls `.toISOString()` and throws `RangeError` on invalid dates.
- **Native wrapper bypass**: `[index.js:default]` checks `typeof structuredClone === "function"` once at module evaluation and does not forward `options` (including `transfer`) to native `structuredClone(any)` when delegating.

## Side Effects
- **Global monkey-patch**: Importing `[monkey-patch.js:1-6]` mutates `globalThis.structuredClone` if `!("structuredClone" in globalThis)` and emits `console.debug("Monkey-patching structuredClone")`.
- **JSON hook invocation**: Calling `[serialize.js:serialize]` with `{json: true}` or `[json.js:stringify]` invokes `value.toJSON()` on objects matching `'toJSON' in value`.
- **Pure core modules**: `[types.js:1-11]`, `[serialize.js:1-161]`, `[deserialize.js:1-79]`, `[index.js:1-25]`, and `[json.js:1-21]` perform no DOM, network, or disk mutations on import.

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
