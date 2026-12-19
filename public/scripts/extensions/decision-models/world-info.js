import { eventSource, event_types, saveSettingsDebounced, substituteParams } from '../../../script.js';
import { t } from '../../i18n.js';
import { ConditionChecks } from './conditions.js';
import { CONDITION_FALLBACKS, DEFAULT_FALLBACK_PROMPT, getFallbackParts, writeFallbackCondition } from './entry-text.js';
import { initDecisionProfileSelect, toggleDecisionElement } from './profile-select.js';
import { evaluateDecisions, getDecisionCapabilities } from './service.js';
import { getDecisionSettings } from './settings.js';

/** @type {import('./conditions.js').ConditionReport|null} */
let lastReport = null;

/**
 * Prepares the checks for one World Info scan, with the settings of the user.
 * @param {object} [options] Options
 * @param {boolean} [options.isDryRun] Whether nothing may be asked
 * @param {AbortSignal} [options.signal] Signal of the generation
 * @returns {ConditionChecks} Checks
 */
export function createConditionChecks({ isDryRun = false, signal } = {}) {
    const { profileId, timeout, threshold, maxRequests, fallback, fallbackPrompt } = getDecisionSettings().worldInfo;
    return new ConditionChecks({
        evaluate: (state, questions, timeLeft) => evaluateDecisions({ state, questions, profileId, timeout: timeLeft, signal, consumer: 'World Info' }),
        timeout,
        maxRequests,
        // A connection that only says yes or no has no likelihood to compare.
        threshold: getDecisionCapabilities(profileId).probabilities ? threshold : undefined,
        substitute: substituteParams,
        writeCondition: entry => writeFallbackCondition(entry, { fallback, prompt: fallbackPrompt, substitute: substituteParams }),
        isDryRun,
    });
}

/**
 * Tells what an entry without a condition is judged by.
 * @param {import('./entry-text.js').DescribedEntry} entry Entry
 * @returns {string} Explanation, or an empty text if there is nothing to judge by
 */
export function describeConditionFallback(entry) {
    const { keywords, content } = getFallbackParts(entry, getDecisionSettings().worldInfo.fallback);
    if (keywords && content) return t`Without a condition, the decision model judges by the keywords and the content.`;
    if (keywords) return t`Without a condition, the decision model judges by the meaning of the keywords.`;
    return content ? t`Without a condition, the decision model judges by the content.` : '';
}

/**
 * Whether a reply must not be written, because conditions could not be checked.
 * @param {import('./conditions.js').ConditionReport} report Report of the scan so far
 * @returns {boolean} True if the user wants to stop in this case
 */
export function shouldStopForUnresolved(report) {
    return report.unresolved > 0 && getDecisionSettings().worldInfo.unresolved === 'stop';
}

/**
 * Keeps the report of a generation, and tells the user if conditions could not be checked.
 * @param {import('./conditions.js').ConditionReport} report Report of the whole scan
 * @param {{isStopped?: boolean}} [options] Whether no reply is written because of it
 */
export function publishConditionReport(report, { isStopped = false } = {}) {
    if (report.isDryRun) return;
    lastReport = report;
    showLastReport();
    if (!report.unresolved || report.error?.code === 'cancelled') return;
    const names = report.entries.filter(x => x.outcome === 'unresolved').slice(0, 3).map(x => x.comment || `${x.world} #${x.uid}`).join(', ');
    const text = t`World Info conditions without an answer: ${report.unresolved} (${names}). ${report.error?.message ?? ''}`;
    if (isStopped) {
        toastr.error(t`${text} No reply was written.`, t`World Info`, { escapeHtml: true });
    } else {
        toastr.warning(t`${text} These entries are not active.`, t`World Info`, { escapeHtml: true });
    }
}

/**
 * Gets what happened to the conditions of World Info entries when the last reply was written. Contains no conditions and no chat text.
 * @returns {import('./conditions.js').ConditionReport|null} Report, or null if no entry had a condition yet
 */
export function getWorldInfoDecisionReport() {
    return structuredClone(lastReport);
}

function showLastReport() {
    const { met = 0, notMet = 0, unresolved = 0, byKeyword = 0, requests = 0, elapsed = 0 } = lastReport ?? {};
    const text = lastReport
        ? t`Last reply: ${met} met, ${notMet} not met, ${unresolved} without an answer, ${byKeyword} decided by keywords. ${requests} requests, ${elapsed} ms.`
        : t`No condition was checked yet.`;
    $('#world_info_decision_report').text(text);
}

/** Connects the controls in the World Info settings. */
export function initWorldInfoDecisionSettings() {
    toggleDecisionElement(document.querySelector('#world_info_decision_settings'));
    toggleDecisionElement(document.querySelector('#entry_edit_template select[name="entryStateSelector"] option[value="decision"]'));

    const settings = () => getDecisionSettings().worldInfo;
    const save = values => {
        Object.assign(settings(), values);
        saveSettingsDebounced();
    };

    const showThresholdSupport = () => {
        const { supported, probabilities } = getDecisionCapabilities(settings().profileId);
        // Without a connection there is nothing to tell yet.
        $('#world_info_decision_threshold').prop('disabled', supported && !probabilities);
        $('#world_info_decision_threshold_hint').toggle(supported && !probabilities);
    };
    const refreshProfiles = initDecisionProfileSelect(document.querySelector('#world_info_decision_profile'), {
        getValue: () => settings().profileId,
        setValue: profileId => {
            save({ profileId });
            showThresholdSupport();
        },
    });

    const readNumber = (element, min, max) => {
        const value = element.valueAsNumber;
        return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : null;
    };
    for (const [id, min, max, field, factor] of /** @type {const} */ ([
        ['#world_info_decision_threshold', 0, 100, 'threshold', 0.01],
        ['#world_info_decision_timeout', 1, 300, 'timeout', 1000],
        ['#world_info_decision_max_requests', 0, 10000, 'maxRequests', 1],
    ])) {
        $(id).on('change', function () {
            const value = readNumber(this, min, max);
            if (value !== null) save({ [field]: value * factor });
            refresh();
        });
    }
    $('#world_info_decision_unresolved').on('change', function () {
        save({ unresolved: $(this).val() === 'stop' ? 'stop' : 'continue' });
    });

    $('#world_info_decision_fallback').on('change', function () {
        save({ fallback: String($(this).val()) });
        refresh();
        // Open entries tell what they are judged by
        $('#world_popup_entries_list select[name="decisionMode"]').trigger('refresh');
    });
    $('#world_info_decision_fallback_prompt').on('change', function () {
        const prompt = String($(this).val()).trim();
        // The default is not saved, so that a better one of a later version is used
        save({ fallbackPrompt: prompt === DEFAULT_FALLBACK_PROMPT ? '' : prompt });
        refresh();
    });
    $('#world_info_decision_fallback_restore').on('click', () => {
        save({ fallbackPrompt: '' });
        refresh();
    });

    const refresh = () => {
        const { threshold, timeout, maxRequests, unresolved, fallback, fallbackPrompt } = settings();
        $('#world_info_decision_fallback').val(fallback);
        $('#world_info_decision_fallback_prompt').val(fallbackPrompt || DEFAULT_FALLBACK_PROMPT);
        $('#world_info_decision_fallback_prompt_block').toggle(fallback !== CONDITION_FALLBACKS.NONE);
        $('#world_info_decision_fallback_restore').toggle(!!fallbackPrompt);
        $('#world_info_decision_threshold').val(Math.round(threshold * 100));
        $('#world_info_decision_timeout').val(Math.round(timeout / 1000));
        $('#world_info_decision_max_requests').val(maxRequests);
        $('#world_info_decision_unresolved').val(unresolved);
        showThresholdSupport();
    };
    refreshProfiles();
    refresh();
    showLastReport();
    // Opening the settings shows what is true now, also after a command or a deleted profile changed it.
    $('#world_info_decision_settings > .inline-drawer-toggle').on('click', refresh);
    eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, showThresholdSupport);
}
