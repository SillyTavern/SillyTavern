import { getRequestHeaders } from '../../../script.js';
import { oai_settings } from '../../openai.js';
import { isValidUrl } from '../../utils.js';
import { getPreviewString, saveTtsProviderSettings } from './index.js';
import { isGeminiDeveloperTts, resolveGoogleTtsModel } from './google-native-models.js';


export class GoogleNativeTtsProvider {
    settings;
    voices = [];
    separator = ' . ';
    audioElement = document.createElement('audio');
    useVoicePicker = true;
    libraryError = false;
    voicesCacheKey = null;
    previewUrls = new Map();

    defaultSettings = {
        voiceMap: {},
        model: '',
        apiType: 'makersuite',
    };

    get settingsHtml() {
        return `
        <small>Hint: Save an API key in the Google AI Studio/Vertex AI connection settings</small>
        <div id="google-native-tts-settings">
            <div>
                <label for="google-tts-api-type">API Type:</label>
                <select id="google-tts-api-type">
                    <option value="makersuite">Google AI Studio (MakerSuite)</option>
                    <option value="vertexai" disabled>Google Vertex AI (unsupported)</option>
                </select>
            </div>
            <div>
                <label for="google-tts-model">Model:</label>
                <select id="google-tts-model">
                    <option value="gemini-3.8-flash-lite-tts">Gemini 3.8 Flash-Lite TTS</option>
                    <option value="gemini-3.8-flash-tts">Gemini 3.8 Flash TTS</option>
                    <optgroup id="google-tts-legacy-models" label="Legacy models (custom endpoints only)">
                        <option value="gemini-2.5-flash-preview-tts">Gemini 2.5 Flash Preview TTS</option>
                        <option value="gemini-2.5-pro-preview-tts">Gemini 2.5 Pro Preview TTS</option>
                        <option value="gemini-3.1-flash-tts-preview">Gemini 3.1 Flash TTS Preview</option>
                    </optgroup>
                </select>
            </div>
        </div>`;
    }

    async loadSettings(settings) {
        if (Object.keys(settings).length === 0) {
            console.info('Using default Google TTS Provider settings');
        }

        this.settings = { ...this.defaultSettings, ...settings };

        const reverseProxy = this.reverseProxy;
        const isNative = isGeminiDeveloperTts(this.settings.apiType, reverseProxy);
        $('#google-tts-api-type').val(this.settings.apiType);
        $('#google-tts-legacy-models').prop('disabled', isNative);
        $('#google-tts-model').val(resolveGoogleTtsModel(this.settings.model, this.settings.apiType, reverseProxy));

        $('#google-tts-api-type, #google-tts-model').on('change', () => this.onSettingsChange());

        try {
            await this.checkReady();
            console.debug('Google TTS: Settings loaded');
        } catch (err) {
            console.warn('Google TTS: Settings loaded, but not ready.', err.message);
        }
    }

    onSettingsChange() {
        this.settings.apiType = $('#google-tts-api-type').val();
        this.settings.model = $('#google-tts-model').val();

        this.voices = []; // Reset voices cache so it re-fetches
        saveTtsProviderSettings();
    }

    async checkReady() {
        await this.fetchTtsVoiceObjects();
    }

    async onRefreshClick() {
        this.voices = [];
        await this.checkReady();
    }

    async getVoice(voiceName) {
        if (this.voices.length === 0) {
            this.voices = await this.fetchTtsVoiceObjects();
        }

        const match = this.voices.find(voice => voice.name === voiceName || voice.voice_id === voiceName);

        if (!match) {
            throw `TTS Voice name ${voiceName} not found`;
        }
        return match;
    }

    async generateTts(text, voiceId) {
        return await this.fetchNativeTtsGeneration(text, voiceId);
    }

    async fetchTtsVoiceObjects() {
        const api = this.settings.apiType;
        const reverseProxy = this.reverseProxy;
        const cacheKey = `${api}|${reverseProxy}`;

        // The voice library is large, and this runs on every chat change
        if (this.voices.length > 0 && this.voicesCacheKey === cacheKey) {
            return this.voices;
        }

        try {
            const response = await fetch('/api/google/list-native-voices', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ api, reverse_proxy: reverseProxy }),
            });

            if (!response.ok) {
                let errorMessage = `HTTP ${response.status}: ${response.statusText}`;

                try {
                    const errorJson = await response.json();
                    if (errorJson.error) {
                        errorMessage = errorJson.error;
                    }
                } catch (parseError) {
                    // Response isn't valid JSON, use the HTTP error message
                    console.debug('Error response is not JSON:', parseError.message);
                }

                throw new Error(errorMessage);
            }

            const responseJson = await response.json();

            if (!responseJson.voices || !Array.isArray(responseJson.voices)) {
                throw new Error('Invalid response format: voices array not found');
            }

            this.voices = responseJson.voices;
            this.libraryError = !!responseJson.library_error;
            // Only a library result is kept, so that a newly saved key or a recovered service is picked up
            this.voicesCacheKey = this.voices.some(voice => voice.type) ? cacheKey : null;
            console.info(`Google TTS: Loaded ${this.voices.length} voices`);

            return this.voices;
        } catch (error) {
            console.error('Failed to fetch Google TTS voices:', error);
            throw error;
        }
    }

    async previewTtsVoice(id) {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;

        try {
            this.audioElement.src = await this.getPreviewUrl(id);
            await this.audioElement.play();
        } catch (error) {
            console.error('TTS Preview Error:', error);
            toastr.error(`Could not generate preview: ${error.message}`);
        }
    }

    /**
     * Gets a playable sample of a voice. Samples are kept, because every generation is billed.
     * @param {string} id Voice name or ID
     * @returns {Promise<string>} Object URL of the audio
     */
    async getPreviewUrl(id) {
        const voice = await this.getVoice(id);
        const cacheKey = `${this.settings.model}|${this.reverseProxy}|${voice.voice_id}`;

        if (!this.previewUrls.has(cacheKey)) {
            const text = getPreviewString(voice.lang || 'en-US');
            // The promise is stored, so that a second click does not start a second billed request
            const url = this.fetchNativeTtsGeneration(text, voice.voice_id)
                .then(async response => URL.createObjectURL(await response.blob()));
            url.catch(() => this.previewUrls.delete(cacheKey));
            this.previewUrls.set(cacheKey, url);
        }

        return this.previewUrls.get(cacheKey);
    }

    dispose() {
        this.audioElement.pause();
        this.previewUrls.forEach(url => url.then(URL.revokeObjectURL, () => { }));
        this.previewUrls.clear();
    }

    get reverseProxy() {
        const url = oai_settings.reverse_proxy;
        return url && isValidUrl(url) ? url : '';
    }

    async fetchNativeTtsGeneration(text, voiceId) {
        console.info(`Generating native Google TTS for voice_id ${voiceId}`);
        const reverseProxy = this.reverseProxy;

        const response = await fetch('/api/google/generate-native-tts', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                text: text,
                voice: voiceId,
                model: this.settings.model,
                api: this.settings.apiType,
                reverse_proxy: reverseProxy,
                proxy_password: reverseProxy ? oai_settings.proxy_password : '',
                vertexai_auth_mode: oai_settings.vertexai_auth_mode,
                vertexai_region: oai_settings.vertexai_region,
                vertexai_express_project_id: oai_settings.vertexai_express_project_id,
            }),
        });

        if (!response.ok) {
            let errorMessage = `HTTP ${response.status}: ${response.statusText}`;
            try {
                const errorJson = await response.json();
                if (errorJson.error) {
                    errorMessage = errorJson.error;
                }
            } catch {
                // Not a JSON response, do nothing and keep the original http error
            }
            throw new Error(errorMessage);
        }
        return response;
    }
}
