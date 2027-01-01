import { renderExtensionTemplateAsync } from '../../extensions.js';
import { getCurrentLocale, t } from '../../i18n.js';
import { Popup, POPUP_TYPE } from '../../popup.js';

const PAGE_SIZE = 50;

const getFilters = () => [
    { key: 'lang', label: t`All languages`, format: formatLanguage },
    { key: 'gender', label: t`All genders` },
    { key: 'pitch', label: t`All pitches` },
    { key: 'accent', label: t`All accents` },
    { key: 'persona', label: t`All personas` },
    { key: 'context', label: t`All contexts` },
    { key: 'type', label: t`All voice types` },
];

function formatLanguage(code) {
    try {
        return new Intl.DisplayNames([getCurrentLocale()], { type: 'language' }).of(code) ?? code;
    } catch (error) {
        console.debug(`TTS: Unknown language code ${code}`, error);
        return code;
    }
}

function createElement(tag, className, text = '') {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
}

/**
 * Filters a voice list.
 * @param {object[]} voices Voices to filter
 * @param {string} search Text to find in the name or description
 * @param {Record<string, string>} selected Required value per property. Empty values are ignored.
 * @returns {object[]} Matching voices
 */
export function filterVoices(voices, search, selected) {
    const query = search.trim().toLowerCase();

    return voices.filter(voice =>
        (!query || `${voice.name} ${voice.description ?? ''}`.toLowerCase().includes(query)) &&
        Object.entries(selected).every(([key, value]) => !value || voice[key] === value));
}

/**
 * Shows a searchable voice list with audio previews.
 * @param {object} options Options
 * @param {object[]} options.voices Voices to list
 * @param {{name: string, voiceName: string}[]} options.targets Voice map rows a voice can be assigned to
 * @param {(target: string, voiceName: string) => void} options.onAssign Called when a voice is chosen
 * @param {(voiceId: string) => Promise<string>} options.getPreviewUrl Gets the audio of a voice sample
 * @param {boolean} [options.libraryError] Whether the list is incomplete
 * @param {boolean} [options.enabled] Whether TTS is turned on
 */
export async function showVoicePicker({ voices, targets, onAssign, getPreviewUrl, libraryError = false, enabled = true }) {
    const template = document.createElement('div');
    template.innerHTML = await renderExtensionTemplateAsync('tts', 'voice-picker');
    const root = template.querySelector('.tts_voice_picker');

    const targetRow = root.querySelector('.tts_voice_picker_target');
    const targetSelect = targetRow.querySelector('select');
    const search = root.querySelector('.tts_voice_picker_search');
    const filterBlock = root.querySelector('.tts_voice_picker_filters');
    const count = root.querySelector('.tts_voice_picker_count');
    const list = root.querySelector('.tts_voice_picker_list');
    const more = root.querySelector('.tts_voice_picker_more');

    const audio = new Audio();
    const selected = {};
    let limit = PAGE_SIZE;
    let playingId = null;
    let playingButton = null;

    const setPlayIcon = (button, icon) => button.firstElementChild.className = `fa-solid ${icon}`;

    function stopPreview() {
        audio.pause();
        if (playingButton) {
            setPlayIcon(playingButton, 'fa-play');
        }
        playingId = null;
        playingButton = null;
    }

    async function togglePreview(voice, button) {
        const wasPlaying = playingId === voice.voice_id;
        stopPreview();
        if (wasPlaying) {
            return;
        }

        playingId = voice.voice_id;
        playingButton = button;
        setPlayIcon(button, 'fa-spinner fa-spin');

        try {
            const url = await getPreviewUrl(voice.voice_id);
            // Another preview was started or the popup was closed in the meantime
            if (playingId !== voice.voice_id) {
                return;
            }
            audio.src = url;
            if (playingButton) {
                setPlayIcon(playingButton, 'fa-stop');
            }
            await audio.play();
        } catch (error) {
            console.error('TTS Preview Error:', error);
            if (playingId === voice.voice_id) {
                stopPreview();
                toastr.error(t`Could not generate preview: ${error.message ?? error}`);
            }
        }
    }

    function createRow(voice) {
        const row = createElement('div', 'tts_voice_picker_row');

        const play = createElement('button', 'menu_button');
        play.type = 'button';
        play.title = t`Play preview`;
        play.append(createElement('i', 'fa-solid fa-play'));
        play.addEventListener('click', () => togglePreview(voice, play));
        if (playingId === voice.voice_id) {
            playingButton = play;
            setPlayIcon(play, audio.paused ? 'fa-spinner fa-spin' : 'fa-stop');
        }

        const info = createElement('div', 'tts_voice_picker_info');
        const details = [voice.lang && formatLanguage(voice.lang), voice.gender, voice.pitch, voice.accent, voice.persona, voice.context];
        info.append(
            createElement('b', '', voice.name),
            createElement('small', '', details.filter(Boolean).join(' · ')),
            createElement('small', '', voice.description ?? ''),
        );
        row.append(play, info);

        const target = targets.find(x => x.name === targetSelect.value);
        if (target) {
            const isSelected = target.voiceName === voice.name;
            const use = createElement('button', 'menu_button', isSelected ? t`Selected` : t`Select`);
            use.type = 'button';
            use.disabled = isSelected;
            use.addEventListener('click', () => {
                onAssign(target.name, voice.name);
                target.voiceName = voice.name;
                render();
            });
            row.append(use);
        }

        return row;
    }

    function render() {
        const matches = filterVoices(voices, search.value, selected);
        playingButton = null;
        list.replaceChildren(...matches.slice(0, limit).map(createRow));
        count.textContent = matches.length ? t`Voices found: ${matches.length}` : t`No voices match the filters.`;
        more.hidden = matches.length <= limit;
    }

    function onFilterChange() {
        limit = PAGE_SIZE;
        render();
    }

    for (const { key, label, format } of getFilters()) {
        const values = [...new Set(voices.map(voice => voice[key]).filter(Boolean))].sort();
        if (values.length < 2) {
            continue;
        }
        const select = createElement('select', 'text_pole');
        select.setAttribute('aria-label', label);
        select.append(new Option(label, ''), ...values.map(value => new Option(format ? format(value) : value, value)));
        select.addEventListener('change', () => {
            selected[key] = select.value;
            onFilterChange();
        });
        filterBlock.append(select);
    }

    targetRow.hidden = targets.length === 0;
    targetSelect.append(...targets.map(target => new Option(target.name, target.name)));
    targetSelect.addEventListener('change', render);
    root.querySelector('.tts_voice_picker_notice').hidden = !libraryError;
    root.querySelector('.tts_voice_picker_disabled').hidden = enabled;
    search.addEventListener('input', onFilterChange);
    more.addEventListener('click', () => {
        limit += PAGE_SIZE;
        render();
    });
    audio.addEventListener('ended', stopPreview);
    render();

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true, okButton: t`Close` });
    await popup.show();
    stopPreview();
}
