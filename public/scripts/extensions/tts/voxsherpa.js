import { getPreviewString, saveTtsProviderSettings } from './index.js';

export class VoxSherpaTtsProvider {
    settings;
    voices = [];
    separator = ' ... ';
    audioElement = document.createElement('audio');
    previewObjectUrl = null;

    defaultSettings = {
        provider_endpoint: 'http://127.0.0.1:9595',
        api_key: '',
        speed: 1.0,
        pitch: 1.0,
        language: '',
        emotion_tags: false,
        smart_punctuation: false,
        clean_markdown: false,
        voiceMap: {},
    };

    get settingsHtml() {
        return `
        <div class="flex-container alignItemsCenter justifySpaceBetween">
            <h4 class="margin0">VoxSherpa TTS</h4>
            <small id="voxsherpa_tts_status">Not connected</small>
        </div>
        <div class="flex-container flexFlowColumn flexGap5">
            <label for="voxsherpa_tts_endpoint">Server Endpoint:</label>
            <input id="voxsherpa_tts_endpoint" type="text" class="text_pole" maxlength="500" value="${this.defaultSettings.provider_endpoint}" placeholder="http://127.0.0.1:9595" />
            <label for="voxsherpa_tts_api_key">API Token (optional):</label>
            <input id="voxsherpa_tts_api_key" type="password" class="text_pole" maxlength="500" placeholder="Leave blank if disabled in VoxSherpa" />
            <label for="voxsherpa_tts_speed">Speed: <span id="voxsherpa_tts_speed_output">${this.defaultSettings.speed}x</span></label>
            <input id="voxsherpa_tts_speed" type="range" value="${this.defaultSettings.speed}" min="0.5" max="2.0" step="0.05" />
            <label for="voxsherpa_tts_pitch">Pitch: <span id="voxsherpa_tts_pitch_output">${this.defaultSettings.pitch}x</span></label>
            <input id="voxsherpa_tts_pitch" type="range" value="${this.defaultSettings.pitch}" min="0.5" max="1.5" step="0.05" />
            <label for="voxsherpa_tts_language">Language Override (optional, Supertonic):</label>
            <input id="voxsherpa_tts_language" type="text" class="text_pole" maxlength="16" placeholder="Auto (e.g. en, hi, ja)" />
            <label class="checkbox_label" for="voxsherpa_tts_emotion_tags">
                <input id="voxsherpa_tts_emotion_tags" type="checkbox" />
                <span>Enable Emotion Tags ([whispers], [angry], etc.)</span>
            </label>
            <label class="checkbox_label" for="voxsherpa_tts_smart_punctuation">
                <input id="voxsherpa_tts_smart_punctuation" type="checkbox" />
                <span>Smart Punctuation Pauses</span>
            </label>
            <label class="checkbox_label" for="voxsherpa_tts_clean_markdown">
                <input id="voxsherpa_tts_clean_markdown" type="checkbox" />
                <span>Clean Markdown &amp; *Actions*</span>
            </label>
        </div>`;
    }

    getEndpoint() {
        return String(this.settings?.provider_endpoint || this.defaultSettings.provider_endpoint)
            .trim()
            .replace(/\/+$/, '');
    }

    getHeaders(isJson = true) {
        const headers = {};
        if (isJson) {
            headers['Content-Type'] = 'application/json';
        }
        const token = String(this.settings?.api_key || '').trim();
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }
        return headers;
    }

    updateStatus(text, ok) {
        const el = $('#voxsherpa_tts_status');
        el.text(text);
        el.css('color', ok ? '#4caf50' : '#f44336');
    }

    onSettingsChange() {
        this.settings.provider_endpoint = String($('#voxsherpa_tts_endpoint').val() || '').trim();
        this.settings.api_key = String($('#voxsherpa_tts_api_key').val() || '').trim();
        this.settings.speed = Number($('#voxsherpa_tts_speed').val());
        this.settings.pitch = Number($('#voxsherpa_tts_pitch').val());
        this.settings.language = String($('#voxsherpa_tts_language').val() || '').trim();
        this.settings.emotion_tags = $('#voxsherpa_tts_emotion_tags').is(':checked');
        this.settings.smart_punctuation = $('#voxsherpa_tts_smart_punctuation').is(':checked');
        this.settings.clean_markdown = $('#voxsherpa_tts_clean_markdown').is(':checked');

        $('#voxsherpa_tts_speed_output').text(`${this.settings.speed}x`);
        $('#voxsherpa_tts_pitch_output').text(`${this.settings.pitch}x`);
        saveTtsProviderSettings();
    }

    async loadSettings(settings) {
        this.settings = Object.assign({}, this.defaultSettings, settings);
        if (!this.settings.voiceMap || typeof this.settings.voiceMap !== 'object') {
            this.settings.voiceMap = {};
        }

        $('#voxsherpa_tts_endpoint').val(this.settings.provider_endpoint);
        $('#voxsherpa_tts_api_key').val(this.settings.api_key);
        $('#voxsherpa_tts_speed').val(this.settings.speed);
        $('#voxsherpa_tts_speed_output').text(`${this.settings.speed}x`);
        $('#voxsherpa_tts_pitch').val(this.settings.pitch);
        $('#voxsherpa_tts_pitch_output').text(`${this.settings.pitch}x`);
        $('#voxsherpa_tts_language').val(this.settings.language);
        $('#voxsherpa_tts_emotion_tags').prop('checked', Boolean(this.settings.emotion_tags));
        $('#voxsherpa_tts_smart_punctuation').prop('checked', Boolean(this.settings.smart_punctuation));
        $('#voxsherpa_tts_clean_markdown').prop('checked', Boolean(this.settings.clean_markdown));

        const handler = () => this.onSettingsChange();
        $('#voxsherpa_tts_endpoint, #voxsherpa_tts_api_key, #voxsherpa_tts_speed, #voxsherpa_tts_pitch, #voxsherpa_tts_language').on('input', handler);
        $('#voxsherpa_tts_emotion_tags, #voxsherpa_tts_smart_punctuation, #voxsherpa_tts_clean_markdown').on('change', handler);

        try {
            await this.checkReady();
        } catch {
            // initVoiceMap() calls checkReady() immediately after loadSettings() and displays status.
        }
    }

    async checkReady() {
        const endpoint = this.getEndpoint();
        if (!endpoint) {
            this.updateStatus('Missing endpoint', false);
            throw new Error('VoxSherpa server endpoint is required.');
        }

        const response = await fetch(`${endpoint}/api/health`, {
            headers: this.getHeaders(false),
        });
        if (!response.ok) {
            this.updateStatus(`HTTP ${response.status}`, false);
            throw new Error(`VoxSherpa HTTP ${response.status}`);
        }

        const data = await response.json();
        if (data?.status !== 'ok') {
            this.updateStatus('Not ready', false);
            throw new Error('VoxSherpa server reported non-ok status.');
        }

        const modelInfo = data.loaded_model ? ` (${data.loaded_model})` : '';
        this.updateStatus(`Connected${modelInfo}`, true);
    }

    async onRefreshClick() {
        this.voices = [];
        await this.checkReady();
    }

    async fetchTtsVoiceObjects() {
        const response = await fetch(`${this.getEndpoint()}/api/voices`, {
            headers: this.getHeaders(false),
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch VoxSherpa voices: HTTP ${response.status}`);
        }

        const data = await response.json();
        this.voices = (data.voices || []).map(voice => ({
            name: voice.name,
            voice_id: voice.voice_id,
            preview_url: null,
            lang: voice.language_code || voice.language || 'en',
        }));
        return this.voices;
    }

    async getVoice(voiceName) {
        if (this.voices.length === 0) {
            await this.fetchTtsVoiceObjects();
        }
        const match = this.voices.find(v => v.name === voiceName)
            || this.voices.find(v => v.voice_id === voiceName);
        if (!match) {
            throw new Error(`TTS Voice "${voiceName}" not found in VoxSherpa`);
        }
        return match;
    }

    async generateTts(text, voiceId) {
        const payload = {
            text,
            voice_id: voiceId,
            speed: Number(this.settings.speed ?? 1.0),
            pitch: Number(this.settings.pitch ?? 1.0),
            emotion_tags: Boolean(this.settings.emotion_tags),
            smart_punctuation: Boolean(this.settings.smart_punctuation),
            clean_markdown: Boolean(this.settings.clean_markdown),
            format: 'wav',
        };
        const language = String(this.settings.language || '').trim();
        if (language) {
            payload.language = language;
        }

        const response = await fetch(`${this.getEndpoint()}/api/tts`, {
            method: 'POST',
            headers: this.getHeaders(true),
            body: JSON.stringify(payload),
        });
        if (!response.ok) {
            let errMsg = `VoxSherpa HTTP ${response.status}`;
            try {
                const err = await response.json();
                errMsg = `[${err.code || response.status}] ${err.error || errMsg}`;
            } catch {
                // Ignore non-JSON error body
            }
            throw new Error(errMsg);
        }
        return response;
    }

    async previewTtsVoice(voiceId) {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;
        if (this.previewObjectUrl) {
            URL.revokeObjectURL(this.previewObjectUrl);
            this.previewObjectUrl = null;
        }

        if (this.voices.length === 0) {
            await this.fetchTtsVoiceObjects();
        }
        const voice = this.voices.find(v => v.voice_id === voiceId || v.name === voiceId);
        const previewText = getPreviewString(voice?.lang || 'en-US');
        const response = await this.generateTts(previewText, voice?.voice_id || voiceId);
        const blob = await response.blob();
        this.previewObjectUrl = URL.createObjectURL(blob);
        this.audioElement.src = this.previewObjectUrl;
        await this.audioElement.play();
    }

    dispose() {
        this.audioElement.pause();
        this.audioElement.src = '';
        if (this.previewObjectUrl) {
            URL.revokeObjectURL(this.previewObjectUrl);
            this.previewObjectUrl = null;
        }
    }
}
