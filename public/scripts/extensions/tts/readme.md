# Provider Requirements.
Because I don't know how, or if you can, and/or maybe I am just too lazy to implement interfaces in JS, here's the requirements of a provider that the extension needs to operate.

### class YourTtsProvider
#### Required
Exported for use in extension index.js, and added to providers list in index.js
1. generateTts(text, voiceId)
2. fetchTtsVoiceObjects()
3. getVoice(voiceName)
4. onRefreshClick()
5. checkReady()
6. loadSettings(settingsObject)
7. settings field
8. settingsHtml field

#### Optional
1. previewTtsVoice()
2. separator field
3. processText(text)
4. dispose()

# Requirement Descriptions
### generateTts(text, voiceId)
Must return `audioData.type in ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/webm']`
Must take text to be rendered and the voiceId to identify the voice to be used

### fetchTtsVoiceObjects()
Required.
Used by the TTS extension to get a list of voice objects from the provider.
Must return an list of voice objects representing the available voices.
1. name: a friendly user facing name to assign to characters. Shows in dropdown list next to user.
2. voice_id: the provider-specific ID passed as the second argument to `generateTts()`
3. preview_url: a URL to a local audio file that will be used to sample voices
4. lang: OPTIONAL language string

### getVoice(voiceName)
Required.
Must return a single voice object matching the provided voiceName. The voice object must have the following at least:
1. name: a friendly user facing name to assign to characters. Shows in dropdown list next to user.
2. voice_id: the provider-specific ID passed as the second argument to `generateTts()`
3. preview_url: a URL to a local audio file that will be used to sample voices
4. lang: OPTIONAL language indicator

### onRefreshClick()
Required.
Users click this button to reconnect/reinit the selected provider.
Responds to the user clicking the refresh button, which is intended to re-initialize the Provider into a working state, like retrying connections or checking if everything is loaded.

### checkReady()
Required.
Throw an error or return a rejected promise to stop voice map initialization and display the error in the TTS UI.
The extension ignores the return value, so returning an `Error` object marks the provider as ready.

### loadSettings(settingsObject)
Required.
Handle the input settings from the TTS extension on provider load.
Put code in here to load your provider settings.

### settings field
Required, used for storing any provider state that needs to be saved.
`saveTtsProviderSettings()` stores this field in `extension_settings.tts[ttsProviderName]`. When the provider is selected, `loadTtsProvider(provider)` passes the saved settings to `loadSettings()`.
TTS extension doesn't expect any specific contents.

### settingsHtml field
Required, injected into the TTS extension UI. Besides adding it, not relied on by TTS extension directly.

### previewTtsVoice()
Optional.
Function to handle playing previews of voice samples if no direct preview_url is available in fetchTtsVoiceObjects() response

### separator field
Optional.
Used when narrate quoted text is enabled.
Defines the string of characters used to introduce separation between between the groups of extracted quoted text sent to the provider. The provider will use this to introduce pauses by default using `...`

### processText(text)
Optional.
A function applied to the input text before passing it to the TTS generator. Can be async.

### dispose()
Optional.
Function to handle cleanup of provider resources when the provider is switched.
