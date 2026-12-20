import { getCustomProvider } from '../../../custom-providers.js';
import { extension_settings } from '../../../extensions.js';
import { t, translate } from '../../../i18n.js';
import { getSecretLabelById } from '../../../secrets.js';
import { findToolsProfile } from '../../../tools-profiles.js';
import { getField, SETUP_FIELDS } from './fields.js';

/**
 * @param {string} key Field key
 * @returns {string} Translated name of a setting
 */
export function getFieldLabel(key) {
    return translate(getField(key)?.label ?? key);
}

/**
 * @param {Record<string, any>} values Values by field key
 * @returns {string} One line with all values
 */
export function summarizeValues(values) {
    return SETUP_FIELDS.filter(({ key }) => values[key] !== undefined)
        .map(({ key }) => t`${getFieldLabel(key)}: ${formatValue(key, values[key])}`).join(' · ');
}

/**
 * Formats the value of a setting for people. Ids become names, and keys are only shown by their label.
 * @param {string} key Field key
 * @param {any} value Value
 * @returns {string} Text
 */
export function formatValue(key, value) {
    if (value === undefined || value === null) return '';
    if (value === '' || (key === 'stop-strings' && value === '[]') || (key === 'prompt-post-processing' && value === 'none')) return t`Empty`;
    if (value === true || value === 'true') return t`Enabled`;
    if (value === false || value === 'false') return t`Disabled`;
    switch (key) {
        case 'secret-id':
            return getSecretLabelById(value) || t`Missing key`;
        case 'regex-preset':
            return extension_settings.regex_presets?.find(preset => preset.id === value)?.name ?? t`Missing preset`;
        case 'tools-profile':
            return findToolsProfile(value)?.name ?? t`Missing profile`;
        case 'decision-profile':
            return extension_settings.connectionManager.profiles.find(profile => profile.id === value)?.name ?? t`Missing profile`;
        case 'custom-connection':
            return formatCustomConnection(value);
        case 'stop-strings':
        case 'openrouter-providers':
            return formatList(value);
        case 'reasoning-effort': {
            const option = document.querySelector(`#openai_reasoning_effort option[value="${CSS.escape(String(value))}"]`);
            return option?.textContent ?? String(value);
        }
        default:
            return typeof value === 'object' ? JSON.stringify(value) : String(value);
    }
}

/**
 * @param {import('../../../custom-providers.js').CustomConnectionSnapshot} connection Saved connection
 * @returns {string} Provider, URL and model
 */
function formatCustomConnection(connection) {
    const { provider, settings } = connection;
    const missing = provider && !getCustomProvider(provider.id);
    return [
        provider ? provider.label : t`Manual`,
        settings?.custom_url,
        settings?.custom_model,
        missing && t`extension unavailable`,
    ].filter(Boolean).join(' · ');
}

/**
 * @param {string} value JSON array
 * @returns {string} Readable list, or the original text if it is not a list
 */
function formatList(value) {
    try {
        const list = JSON.parse(value);
        return Array.isArray(list) ? list.map(x => JSON.stringify(x)).join(', ') : value;
    } catch {
        return value;
    }
}
