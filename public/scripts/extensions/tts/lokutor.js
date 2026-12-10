import { event_types, eventSource, getRequestHeaders } from '../../../script.js';
import { SECRET_KEYS, secret_state } from '../../secrets.js';
import { getPreviewString, initVoiceMap, saveTtsProviderSettings } from './index.js';

export { LokutorTtsProvider };

class LokutorTtsProvider {
    settings;
    voices = [];
    stockVoices = [];
    separator = ' . ';
    audioElement = document.createElement('audio');

    defaultSettings = {
        voiceMap: {},
        speed: 1,
        customVoices: [],
    };

    get settingsHtml() {
        return `
        <div class="flex-container alignItemsCenter">
            <div class="flex1">
                <a href="https://app.lokutor.com" target="_blank">Lokutor API Key</a>
            </div>
            <div id="lokutor_tts_key" class="menu_button menu_button_icon manage-api-keys" data-key="api_key_lokutor">
                <i class="fa-solid fa-key"></i>
                <span>API Key</span>
            </div>
        </div>
        <label for="lokutor_tts_custom_voices">Cloned voice IDs (comma separated, optional):</label>
        <input id="lokutor_tts_custom_voices" type="text" class="text_pole">
        <label for="lokutor_tts_speed">Speed: <span id="lokutor_tts_speed_output"></span></label>
        <input type="range" id="lokutor_tts_speed" value="1" min="0.5" max="2" step="0.05">`;
    }

    constructor() {
        this.handler = (/** @type {string} */ key) => {
            if (key !== SECRET_KEYS.LOKUTOR) return;
            $('#lokutor_tts_key').toggleClass('success', !!secret_state[SECRET_KEYS.LOKUTOR]);
        };
    }

    dispose() {
        [event_types.SECRET_WRITTEN, event_types.SECRET_DELETED, event_types.SECRET_ROTATED].forEach(event => {
            eventSource.removeListener(event, this.handler);
        });
    }

    async loadSettings(settings) {
        this.settings = settings;
        this.settings.voiceMap ??= {};
        this.settings.speed ??= this.defaultSettings.speed;
        this.settings.customVoices ??= [];

        $('#lokutor_tts_custom_voices').val(this.settings.customVoices.join(', ')).on('change', async () => {
            this.onSettingsChange();
            await initVoiceMap();
        });
        $('#lokutor_tts_speed').val(this.settings.speed).on('input', () => this.onSettingsChange());
        $('#lokutor_tts_speed_output').text(this.settings.speed);

        $('#lokutor_tts_key').toggleClass('success', !!secret_state[SECRET_KEYS.LOKUTOR]);
        [event_types.SECRET_WRITTEN, event_types.SECRET_DELETED, event_types.SECRET_ROTATED].forEach(event => {
            eventSource.on(event, this.handler);
        });
    }

    onSettingsChange() {
        this.settings.customVoices = String($('#lokutor_tts_custom_voices').val()).split(',').map(v => v.trim()).filter(v => v);
        this.settings.speed = Number($('#lokutor_tts_speed').val());
        $('#lokutor_tts_speed_output').text(this.settings.speed);
        saveTtsProviderSettings();
    }

    async checkReady() {
        await this.fetchTtsVoiceObjects();
    }

    async onRefreshClick() {
        this.stockVoices = [];
        await this.checkReady();
    }

    async fetchTtsVoiceObjects() {
        if (this.stockVoices.length === 0) {
            const response = await fetch('/api/speech/lokutor/voices', {
                method: 'POST',
                headers: getRequestHeaders({ omitContentType: true }),
            });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            const data = await response.json();
            this.stockVoices = data.voices.map(v => ({ name: v.name, voice_id: v.id }));
        }
        const customVoices = this.settings.customVoices.map(id => ({ name: id, voice_id: id }));
        this.voices = [...this.stockVoices, ...customVoices];
        return this.voices;
    }

    async getVoice(voiceName) {
        if (this.voices.length === 0) {
            await this.fetchTtsVoiceObjects();
        }
        const match = this.voices.find(v => v.name === voiceName || v.voice_id === voiceName);
        if (!match) {
            throw `TTS Voice name ${voiceName} not found`;
        }
        return match;
    }

    async generateTts(text, voiceId) {
        if (!secret_state[SECRET_KEYS.LOKUTOR]) {
            throw new Error('No Lokutor API key found');
        }

        const response = await fetch('/api/speech/lokutor/generate', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ text, voice: voiceId, speed: this.settings.speed }),
        });

        if (!response.ok) {
            throw new Error(`Lokutor TTS failed: ${await response.text() || response.statusText}`);
        }
        return response;
    }

    async previewTtsVoice(voiceId) {
        try {
            this.audioElement.pause();
            const response = await this.generateTts(getPreviewString('en-US'), voiceId);
            const url = URL.createObjectURL(await response.blob());
            this.audioElement.src = url;
            this.audioElement.onended = () => URL.revokeObjectURL(url);
            await this.audioElement.play();
        } catch (error) {
            toastr.error(String(error), 'TTS Preview Failed');
        }
    }
}
