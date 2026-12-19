import { getProfileKind, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { getProfileById } from '../../connection-profiles/store.js';
import { t } from '../../i18n.js';
import { hasProviderKey, sendProviderRequest } from '../../provider-requests.js';
import { DECISION_SERVICES } from './connection.js';
import { getDecisionSettings, isDecisionModelsEnabled } from './settings.js';

/**
 * @typedef {object} DecisionModel
 * @property {string} id Name to use in requests
 * @property {string} [description] What the service says about it
 */

/**
 * Asks a service which models it has. Nothing but the saved key is sent.
 * @param {object} connection Connection, such as a decision profile
 * @param {string} connection.url Full address of the decision route
 * @param {string} [connection.secret-id] Saved key to use. Default: the active one.
 * @param {AbortSignal} [signal] Signal to cancel
 * @returns {Promise<DecisionModel[]>} Models
 * @throws {Error} If the service does not tell. Its message can be shown to the user.
 */
export async function listDecisionModels({ url, 'secret-id': secretId }, signal) {
    const service = Object.values(DECISION_SERVICES).find(x => x.url === url);
    if (service?.models) {
        return service.models.map(id => ({ id }));
    }
    if (service && !hasProviderKey(url)) {
        throw new Error(t`Save your API key to see all models.`);
    }

    // A sibling of the decision route, as documented for System One and the API of OpenAI
    const response = await sendProviderRequest({
        url: new URL('models', url).href,
        method: 'GET',
        auth: { mode: 'bearer', optional: !secretId },
        secretId,
        signal,
    });
    if ([401, 403].includes(response.status)) {
        throw new Error(t`The service did not accept the API key.`);
    }
    const data = response.ok ? await response.json().catch(() => null) : null;
    // llama.cpp has chat models too, and marks those that decide. Other servers mark nothing.
    const deciders = Array.isArray(data?.data) ? data.data.filter(x => x?.architecture?.output_modalities?.includes?.('decisions')) : [];
    const listed = deciders.length ? deciders : data?.models ?? data?.data;
    const models = (Array.isArray(listed) ? listed : [])
        .map(x => ({ id: x?.name ?? x?.id, ...(typeof x?.description === 'string' ? { description: x.description } : {}) }))
        .filter(x => typeof x.id === 'string' && x.id);
    if (!models.length) {
        throw new Error(t`This server does not list its models. Enter the name yourself.`);
    }
    return models;
}

/**
 * Lists the models of the service that a saved decision model uses.
 * @param {string} [profileId] Decision profile. Default: the selected one.
 * @param {AbortSignal} [signal] Signal to cancel
 * @returns {Promise<DecisionModel[]>} Models
 * @throws {Error} If the service does not tell, or if this is not a decision profile
 */
export async function listModelsOfProfile(profileId, signal) {
    if (!isDecisionModelsEnabled()) throw new Error(t`Decision Models is switched off`);
    const profile = getProfileById(profileId || getDecisionSettings().profileId);
    if (!profile || getProfileKind(profile) !== PROFILE_KINDS.DECISION) {
        throw new Error(t`Choose a decision model. Chat connections list their models under API Connections.`);
    }
    return await listDecisionModels(profile, signal);
}
