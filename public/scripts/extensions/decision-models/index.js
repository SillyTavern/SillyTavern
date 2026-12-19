import { event_types, eventSource } from '../../../script.js';
import { getProfileKind, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { deleteProfile, getProfileById, isConnectionManagerEnabled, saveProfile } from '../../connection-profiles/store.js';
import { renderExtensionTemplateAsync } from '../../extensions.js';
import { t } from '../../i18n.js';
import { Popup } from '../../popup.js';
import { createProviderKeyButton, hasProviderKey } from '../../provider-requests.js';
import { escapeHtml } from '../../utils.js';
import { initDecisionSlashCommands } from './commands.js';
import { getServiceLabel } from './connection.js';
import { editDecisionModel } from './editor.js';
import { initLocalModelPanel, isLocalProfile } from './local.js';
import { initDecisionProfileSelect } from './profile-select.js';
import { evaluateDecisions } from './service.js';
import { getDecisionSettings, MODULE_NAME, setDefaultDecisionProfile } from './settings.js';

/**
 * Decision models answer structured questions about the chat, apart from the model that writes.
 *
 * This adds the commands and the settings. Features outside of this folder ask `isDecisionModelsEnabled()`, and work without decisions if this extension is switched off.
 */

/**
 * @returns {any|null} The selected profile, if it is one that only decides. Others belong to the Connection Manager.
 */
function getSelectedDecisionProfile() {
    const profile = getProfileById(getDecisionSettings().profileId);
    return profile && getProfileKind(profile) === PROFILE_KINDS.DECISION ? profile : null;
}

/** @returns {string} What is selected, in one line */
function describeSelected() {
    const profile = getProfileById(getDecisionSettings().profileId);
    if (!profile) return t`Nothing can be decided until you select or add one.`;
    if (getProfileKind(profile) !== PROFILE_KINDS.DECISION) {
        return t`This chat connection answers the questions. You can change it under API Connections.`;
    }
    if (isLocalProfile(profile)) return '';
    const service = getServiceLabel(profile.url);
    return hasProviderKey(profile.url) ? t`${profile.model} from ${service}. API key saved.` : t`${profile.model} from ${service}. No API key saved.`;
}

function showSelected() {
    const profile = getSelectedDecisionProfile();
    document.querySelector('#decision_models_key').replaceChildren(...(profile && !isLocalProfile(profile) ? [createProviderKeyButton(profile.url)] : []));
    $('#decision_models_edit, #decision_models_delete').toggle(!!profile);
    $('#decision_models_test').toggle(!!getProfileById(getDecisionSettings().profileId));
    $('#decision_models_profile_hint').toggle(isConnectionManagerEnabled());
    $('#decision_models_details').text(describeSelected());
    $('#decision_models_status').text('');
}

/** @param {any} [profile] Decision profile to change. Without one, a new one is added and selected. */
async function editProfile(profile) {
    const value = await editDecisionModel(profile);
    if (!value) return;
    try {
        const { id } = await saveProfile(value);
        if (!profile) await setDefaultDecisionProfile(id);
    } catch (error) {
        toastr.error(error.message, t`Decision Models`);
    }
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
    $('#decision_models_add').on('click', () => editProfile());
    $('#decision_models_edit').on('click', () => editProfile(getSelectedDecisionProfile()));
    $('#decision_models_delete').on('click', onDeleteClick);
    $('#decision_models_test').on('click', onTestClick);
    initLocalModelPanel(document.querySelector('#decision_models_local'), () => isLocalProfile(getSelectedDecisionProfile()));
    for (const event of [event_types.DECISION_PROFILE_CHANGED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED, event_types.SECRET_WRITTEN, event_types.SECRET_DELETED, event_types.SECRET_ROTATED]) {
        eventSource.on(event, showSelected);
    }
    showSelected();
}
