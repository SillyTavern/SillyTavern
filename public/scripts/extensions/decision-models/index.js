import { event_types, eventSource } from '../../../script.js';
import { getProfileKind, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { deleteProfile, getProfileById } from '../../connection-profiles/store.js';
import { renderExtensionTemplateAsync } from '../../extensions.js';
import { t } from '../../i18n.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { createProviderKeyButton } from '../../provider-requests.js';
import { escapeHtml } from '../../utils.js';
import { initDecisionSlashCommands } from './commands.js';
import { DECISION_SERVICES, selectDecisionModel } from './connection.js';
import { initDecisionProfileSelect } from './profile-select.js';
import { evaluateDecisions } from './service.js';
import { getDecisionSettings, MODULE_NAME, setDefaultDecisionProfile } from './settings.js';

/**
 * Decision models answer structured questions about the chat, apart from the model that writes.
 *
 * This adds the commands and the settings. Features outside of this folder ask `isDecisionModelsEnabled()`, and work without decisions if this extension is switched off.
 */

const OTHER_SERVICE = 'other';

/**
 * @returns {any|null} The selected profile, if it is one that only decides. Others belong to the Connection Manager.
 */
function getSelectedDecisionProfile() {
    const profile = getProfileById(getDecisionSettings().profileId);
    return profile && getProfileKind(profile) === PROFILE_KINDS.DECISION ? profile : null;
}

function showSelected() {
    const profile = getSelectedDecisionProfile();
    document.querySelector('#decision_models_key').replaceChildren(...(profile ? [createProviderKeyButton(profile.url)] : []));
    $('#decision_models_delete').toggle(!!profile);
    $('#decision_models_test').toggle(!!getProfileById(getDecisionSettings().profileId));
    $('#decision_models_status').text('');
}

async function onAddClick() {
    const form = $(await renderExtensionTemplateAsync(MODULE_NAME, 'add'));
    const service = form.find('[name="service"]');
    const url = form.find('[name="url"]');
    const model = form.find('[name="model"]');
    service.append(...Object.entries(DECISION_SERVICES).map(([id, { label }]) => new Option(label, id)), new Option(t`Other server`, OTHER_SERVICE));
    const showService = () => {
        form.find('[data-for="url"]').toggle(service.val() === OTHER_SERVICE);
        model.val(DECISION_SERVICES[String(service.val())]?.model ?? '');
    };
    service.on('change', showService);
    showService();

    await callGenericPopup(form, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Add`,
        cancelButton: t`Cancel`,
        // Stays open if something is missing, so that nothing has to be typed again.
        onClosing: async popup => {
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            try {
                const api = service.val() === OTHER_SERVICE ? String(url.val()).trim() : String(service.val());
                if (!api) throw new Error(t`Enter the address of the server.`);
                await selectDecisionModel({ api, model: String(model.val()).trim() });
                return true;
            } catch (error) {
                toastr.warning(error.message, t`Decision Models`);
                return false;
            }
        },
    });
}

async function onDeleteClick() {
    const profile = getSelectedDecisionProfile();
    if (!profile || !await Popup.show.confirm(t`Delete this decision model?`, escapeHtml(profile.name))) return;
    await deleteProfile(profile.id);
    await setDefaultDecisionProfile('');
}

async function onTestClick() {
    const button = $('#decision_models_test');
    if (button.hasClass('disabled')) return;
    const status = $('#decision_models_status').text(t`Checking…`);
    button.addClass('disabled');
    try {
        const { answers, model, elapsed, error } = await evaluateDecisions({
            state: 'Rain is falling on the roof.',
            questions: { rain: { type: 'boolean', instruction: 'Is it raining?' } },
            consumer: 'settings test',
        });
        status.text(answers.rain.status === 'ok' ? t`${model} answered in ${Math.round(elapsed)} ms.` : error?.message ?? t`There was no answer.`);
    } finally {
        button.removeClass('disabled');
    }
}

export async function init() {
    initDecisionSlashCommands();
    $('#extensions_settings').append(await renderExtensionTemplateAsync(MODULE_NAME, 'settings'));
    initDecisionProfileSelect(document.querySelector('#decision_models_profile'), {
        getValue: () => getDecisionSettings().profileId,
        setValue: setDefaultDecisionProfile,
        emptyLabel: t`None`,
    });
    $('#decision_models_add').on('click', onAddClick);
    $('#decision_models_delete').on('click', onDeleteClick);
    $('#decision_models_test').on('click', onTestClick);
    for (const event of [event_types.DECISION_PROFILE_CHANGED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED]) {
        eventSource.on(event, showSelected);
    }
    showSelected();
}
