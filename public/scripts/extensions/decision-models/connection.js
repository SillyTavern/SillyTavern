import { DECISION_PROTOCOLS, getProfileKind, normalizeProfile, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { getProfileById, getProfiles, saveProfile } from '../../connection-profiles/store.js';
import { t } from '../../i18n.js';
import { getUniqueName } from '../../utils.js';
import { getDecisionSettings, setDefaultDecisionProfile } from './settings.js';

/**
 * Services with a known address, by the name used in scripts. Any other System One server is given by its address.
 * `models` is only there if the service cannot tell which of its models answer decisions (https://developers.openai.com/api/docs/guides/decisions).
 * @type {Readonly<Record<string, {label: string, protocol: string, url: string, model: string, models?: string[]}>>}
 */
export const DECISION_SERVICES = Object.freeze({
    openai: { label: 'OpenAI', protocol: DECISION_PROTOCOLS.OPENAI, url: 'https://api.openai.com/v1/decisions', model: 'gpt-6-luna', models: ['gpt-6-luna'] },
    local: { label: 'Local', protocol: DECISION_PROTOCOLS.LOCAL, url: '', model: 'kev-0.8b', models: ['kev-0.8b'] },
    jev: { label: 'Jev', protocol: DECISION_PROTOCOLS.SYSTEM_ONE, url: 'https://api.typesafe.ai/v1/systemone', model: 'jev-latest' },
});

/**
 * @param {any} profile Saved profile
 * @returns {boolean} Whether it only answers decisions
 */
const isDecisionConnection = profile => !!profile && getProfileKind(profile) === PROFILE_KINDS.DECISION;

/**
 * @param {string} url Address of a decision server
 * @returns {string} Name of the service, or the host of the server
 */
export function getServiceLabel(url) {
    return Object.values(DECISION_SERVICES).find(x => x.url === url)?.label ?? (URL.canParse(url) ? new URL(url).host : '');
}

/**
 * @param {{url: string, model: string}} connection Connection without a name
 * @param {string} [ownId] Id of the profile that is named, if it is saved already
 * @returns {string} Name that no other profile has
 */
export function getDecisionConnectionName({ url, model }, ownId) {
    return getUniqueName(`${getServiceLabel(url)} ${model}`.trim(), name => getProfiles().some(x => x.name === name && x.id !== ownId)) ?? '';
}

/**
 * @param {string} key Limit of a decision server
 * @returns {string} Name of it
 */
export function getLimitLabel(key) {
    return { requestTokens: t`Tokens per request`, questionTokens: t`Tokens per question`, questions: t`Questions per request`, concurrent: t`Requests at the same time` }[key] ?? key;
}

/**
 * Sets the API and the model that answer decisions. A saved connection with both is used again.
 * No saved connection is changed, because Connection Profiles and features may refer to it.
 * @param {object} connection Connection
 * @param {string} [connection.api] Name of a service, or the full address of a System One server. Default: the current one.
 * @param {string} [connection.model] Model. Default: the usual one of the service.
 * @returns {Promise<void>}
 * @throws {Error} If the API or the model is missing or not valid. Nothing is changed then.
 */
export async function selectDecisionModel({ api = '', model = '' }) {
    const serviceName = api.toLowerCase();
    const service = Object.hasOwn(DECISION_SERVICES, serviceName) ? DECISION_SERVICES[serviceName] : null;
    const current = getProfileById(getDecisionSettings().profileId);
    if (!api && !isDecisionConnection(current)) {
        throw new Error(t`Choose the API too: ${Object.keys(DECISION_SERVICES).join(', ')}, or the full address of a server.`);
    }

    const source = api ? { kind: PROFILE_KINDS.DECISION, protocol: service?.protocol, url: service?.url ?? api } : current;
    const { protocol, url, 'secret-id': secretId } = normalizeProfile(source);
    const wanted = { protocol, url, model: model || service?.model || '' };

    // Prefers the current one, if several fit.
    const existing = [current, ...getProfiles()].find(x => isDecisionConnection(x) && Object.entries(wanted).every(([key, value]) => x[key] === value));
    if (existing) {
        await setDefaultDecisionProfile(existing.id);
        return;
    }

    const created = await saveProfile({ kind: PROFILE_KINDS.DECISION, name: getDecisionConnectionName(wanted), ...wanted, ...(secretId ? { 'secret-id': secretId } : {}) });
    await setDefaultDecisionProfile(created.id);
}
