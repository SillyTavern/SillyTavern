import { event_types, eventSource } from '../../../script.js';
import { DECISION_PROTOCOLS, normalizeProfile, PROFILE_KINDS, validateProfile } from '../../connection-profiles/model.js';
import { getProfiles } from '../../connection-profiles/store.js';
import { renderExtensionTemplateAsync } from '../../extensions.js';
import { t, translate } from '../../i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { createProviderKeyButton } from '../../provider-requests.js';
import { DECISION_SERVICES, getDecisionConnectionName, getLimitLabel } from './connection.js';
import { listDecisionModels } from './models.js';
import { MODULE_NAME } from './settings.js';

const OTHER_MODEL = '';
const LIMITS = ['requestTokens', 'questionTokens', 'questions', 'concurrent'];

/** Any other server, by what it speaks */
const OTHER_SERVERS = Object.freeze({
    [DECISION_PROTOCOLS.SYSTEM_ONE]: { placeholder: 'https://example.com/v1/systemone' },
    [DECISION_PROTOCOLS.OPENAI]: { placeholder: 'https://example.com/v1/decisions' },
});

/**
 * @param {string} protocol What the server speaks
 * @returns {string} Visible name
 */
function getOtherServerLabel(protocol) {
    switch (protocol) {
        case DECISION_PROTOCOLS.SYSTEM_ONE: return t`Other server (System One)`;
        case DECISION_PROTOCOLS.OPENAI: return t`Other server (OpenAI Decisions)`;
        // Of a newer version. It stays as it is.
        default: return t`Other server (${protocol})`;
    }
}

/**
 * Shows the form to add or change a decision model. Saves nothing itself.
 * @param {Record<string, any>} [profile] Existing decision profile
 * @returns {Promise<Record<string, any>|null>} Profile to save, or null if it was canceled
 */
export async function editDecisionModel(profile) {
    const form = $(await renderExtensionTemplateAsync(MODULE_NAME, 'editor'))[0];
    const part = name => /** @type {any} */ (form.querySelector(`[data-field="${name}"]`));
    const toggle = (name, visible) => { /** @type {HTMLElement} */ (form.querySelector(`[data-for="${name}"]`)).style.display = visible ? '' : 'none'; };
    const [service, url, modelChoice, model, name] = ['service', 'url', 'model-choice', 'model', 'name'].map(part);

    // Attributes like this one do not survive in a template
    service.setAttribute('autofocus', '');
    part('title').textContent = profile ? t`Edit decision model` : t`New decision model`;
    const protocols = new Set([...Object.keys(OTHER_SERVERS), ...(profile ? [profile.protocol] : [])]);
    service.append(
        ...Object.entries(DECISION_SERVICES).map(([id, { label }]) => new Option(label, id)),
        ...[...protocols].map(id => new Option(getOtherServerLabel(id), `other:${id}`)),
    );
    const limits = Object.fromEntries(LIMITS.map(key => {
        const input = document.createElement('input');
        Object.assign(input, { type: 'number', min: '1', className: 'text_pole', value: profile?.limits?.[key] ?? '' });
        const label = document.createElement('label');
        const text = document.createElement('span');
        text.textContent = getLimitLabel(key);
        label.append(text, input);
        part('limits').append(label);
        return [key, input];
    }));
    form.querySelector('details').open = Object.keys(profile?.limits ?? {}).length > 0;

    const getService = () => DECISION_SERVICES[service.value];
    const getAddress = () => getService()?.url ?? url.value.trim();
    const readModel = () => modelChoice.value === OTHER_MODEL ? model.value.trim() : modelChoice.value;
    const read = () => {
        const { 'secret-id': secretId, ...kept } = profile ?? {};
        const address = getAddress();
        const value = {
            ...kept,
            kind: PROFILE_KINDS.DECISION,
            protocol: getService()?.protocol ?? service.value.replace('other:', ''),
            url: address,
            model: readModel(),
            // A key belongs to one host
            ...(secretId && address === profile.url ? { 'secret-id': secretId } : {}),
            limits: Object.fromEntries(Object.entries(limits).filter(([, input]) => input.value !== '').map(([key, input]) => [key, Number(input.value)])),
        };
        return normalizeProfile({ ...value, name: name.value.trim() || getDecisionConnectionName(value) });
    };
    const showName = () => { name.placeholder = getDecisionConnectionName({ url: getAddress(), model: readModel() }, profile?.id); };

    /**
     * @param {import('./models.js').DecisionModel[]} models Known models
     * @param {string} current Selected model
     */
    const showModels = (models, current) => {
        const listed = models.some(x => x.id === current) || !current || !models.length ? models : [{ id: current }, ...models];
        modelChoice.replaceChildren(
            ...listed.map(x => new Option(x.description ? `${x.id} (${x.description})` : x.id, x.id)),
            new Option(t`Other model…`, OTHER_MODEL),
        );
        modelChoice.value = listed.length ? current || listed[0].id : OTHER_MODEL;
        if (!listed.length) model.value = current;
        modelChoice.closest('label').style.display = listed.length ? '' : 'none';
        toggle('model', modelChoice.value === OTHER_MODEL);
        showName();
    };

    let request = new AbortController();
    const loadModels = async () => {
        request.abort();
        request = new AbortController();
        const { signal } = request;
        const address = getAddress();
        const status = part('model-status');
        if (!URL.canParse(address)) {
            status.textContent = '';
            return;
        }
        status.textContent = t`Loading models…`;
        try {
            const secretId = address === profile?.url ? profile['secret-id'] : undefined;
            const models = await listDecisionModels({ url: address, 'secret-id': secretId }, signal);
            if (signal.aborted) return;
            showModels(models, readModel());
            status.textContent = '';
        } catch (error) {
            if (!signal.aborted) status.textContent = error.message;
        }
    };

    const showAddress = () => {
        const address = getAddress();
        const isServer = URL.canParse(address) && !!new URL(address).host;
        part('key').replaceChildren(...(isServer ? [createProviderKeyButton(address)] : []));
        void loadModels();
    };
    const showService = (current) => {
        const known = getService();
        toggle('url', !known);
        // There is only one
        toggle('models', known?.protocol !== DECISION_PROTOCOLS.LOCAL);
        url.placeholder = OTHER_SERVERS[service.value.replace('other:', '')]?.placeholder ?? '';
        showModels(known ? [{ id: known.model }] : [], current ?? known?.model ?? '');
        showAddress();
    };

    const known = Object.entries(DECISION_SERVICES).find(([, x]) => x.url === profile?.url && x.protocol === profile.protocol)?.[0];
    if (profile) {
        service.value = known ?? `other:${profile.protocol}`;
        url.value = known ? '' : profile.url;
        name.value = profile.name;
    }
    showService(profile?.model);

    service.addEventListener('change', () => showService());
    url.addEventListener('change', showAddress);
    modelChoice.addEventListener('change', () => {
        toggle('model', modelChoice.value === OTHER_MODEL);
        showName();
        if (modelChoice.value === OTHER_MODEL) model.focus();
    });
    model.addEventListener('input', showName);

    const problems = part('problems');
    const popup = new Popup(form, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        allowVerticalScrolling: true,
        // Stays open if something is missing, so that nothing has to be typed again
        onClosing: closing => {
            if (closing.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const issues = validateProfile(read(), getProfiles());
            problems.replaceChildren(...issues.map(({ message }) => Object.assign(document.createElement('div'), { textContent: translate(message) })));
            problems.scrollIntoView({ block: 'nearest' });
            return !issues.length;
        },
    });
    const keyEvents = [event_types.SECRET_WRITTEN, event_types.SECRET_DELETED, event_types.SECRET_ROTATED];
    keyEvents.forEach(event => eventSource.on(event, showAddress));
    try {
        return await popup.show() === POPUP_RESULT.AFFIRMATIVE ? read() : null;
    } finally {
        request.abort();
        keyEvents.forEach(event => eventSource.removeListener(event, showAddress));
    }
}
