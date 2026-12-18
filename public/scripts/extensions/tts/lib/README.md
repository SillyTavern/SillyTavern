# TTS Extension Runtime Libraries (`tts/lib`)

## Overview
Vendored browser-side audio and neural TTS runtime libraries supporting SillyTavern's built-in TTS extension. Contains the vendored `kokoro-js` ESM bundle (`kokoro.web.js`) consumed by `../kokoro-worker.js` for client-side ONNX speech synthesis, and an `AudioWorkletProcessor` (`pcm-processor.js`) consumed by `../tts-webui.js` for low-latency streaming 16-bit PCM playback.

### Vendored Package Metadata: kokoro-js
- Author: hexgrad
- NPM: <https://www.npmjs.com/package/kokoro-js>
- Version: 1.2.0
- License: Apache-2.0
- Last updated: 2025-03-10

## Interface
- `KokoroTTS` [kokoro.web.js:KokoroTTS]: Vendored ESM export from `kokoro-js` v1.2.0 providing ONNX model loading (`KokoroTTS.from_pretrained`) and speech synthesis (`generate`).
- `TextSplitterStream` [kokoro.web.js:TextSplitterStream]: Vendored ESM export from `kokoro-js` v1.2.0 for streaming text chunking.
- `PCMProcessor` [pcm-processor.js:PCMProcessor]: `AudioWorkletProcessor` subclass registered under the processor name `'pcm-processor'` [pcm-processor.js:registerProcessor].
  - `PCMProcessor.constructor()` [pcm-processor.js:PCMProcessor.constructor]: Initializes the 30-second 24kHz `Float32Array` ring buffer (`this.buffer`), read/write cursors, `this.pendingBytes`, `this.volume` (`1.0`), and attaches `this.port.onmessage` accepting `{ pcmData }` (little-endian 16-bit signed PCM bytes) or `{ volume }` (`number`).
  - `PCMProcessor.process(inputs, outputs, parameters)` [pcm-processor.js:PCMProcessor.process]: Streams buffered `Float32` samples scaled by `this.volume` to `outputs[0][0]` and returns `true`.
- Subdirectories: None.

## Invariants
- **16-bit sample framing**: Incoming `pcmData` bytes are prepended with any leftover `this.pendingBytes`; only `Math.floor(combined.length / 2)` complete 16-bit samples are decoded (`int16Array[i] / 32768.0`), and any trailing odd byte is carried forward in `this.pendingBytes` [pcm-processor.js:PCMProcessor.constructor].
- **Message field exclusivity**: `this.port.onmessage` checks `if (event.data.pcmData)` before `else if (event.data.volume !== undefined)`; a single message containing both `pcmData` and `volume` will process `pcmData` and ignore `volume` [pcm-processor.js:PCMProcessor.constructor].
- **Volume lower bound**: `this.volume` is clamped at a minimum of `0` via `Math.max(0, event.data.volume)`, with no upper clamp (allowing gain > `1.0`) [pcm-processor.js:PCMProcessor.constructor].
- **Ring buffer wrap behavior**: `this.writeIndex` advances modulo `this.buffer.length` (`720000` samples), so the `if (this.writeIndex >= this.buffer.length)` buffer-doubling branch is never reached; writers must not outpace `this.readIndex` by more than `this.buffer.length` samples [pcm-processor.js:PCMProcessor.constructor].
- **Mono output and worklet lifetime**: `process()` writes only to `outputs[0][0]` (`output[0]`) when `output.length > 0 && this.readIndex !== this.writeIndex`, and unconditionally returns `true` to keep the `AudioWorkletProcessor` active [pcm-processor.js:PCMProcessor.process].
- **Vendored bundle compatibility**: `kokoro.web.js` is a minified `kokoro-js` v1.2.0 bundle and must preserve its `KokoroTTS` and `TextSplitterStream` exports and ONNX Runtime Web asset references (`ort-wasm-simd-threaded.jsep.wasm`, `ort.bundle.min.mjs`) [kokoro.web.js:KokoroTTS], [kokoro.web.js:TextSplitterStream].

## Side Effects
- **AudioWorklet registration**: Evaluating `pcm-processor.js` inside an `AudioWorkletGlobalScope` invokes `registerProcessor('pcm-processor', PCMProcessor)` [pcm-processor.js:registerProcessor].
- **Audio buffer and state mutation**: `this.port.onmessage` mutates `this.pendingBytes`, `this.buffer`, `this.writeIndex`, and `this.volume` [pcm-processor.js:PCMProcessor.constructor]; `process()` mutates `outputs[0][0]` (`channelData`) and `this.readIndex` [pcm-processor.js:PCMProcessor.process].
- **WASM/Model runtime**: `kokoro.web.js` loads ONNX Runtime Web WASM artifacts and executes client-side model download/inference when instantiated by a Web Worker [kokoro.web.js:KokoroTTS].

## Verification
- Run: `npm run test:unit --prefix tests`
- Run: `npm run lint`
