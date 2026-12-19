import { SETUP_FIELDS } from './fields.js';

/**
 * Optional help from a model when reviewing suggestions. The model only sorts suggestions that were already
 * found locally, into three fixed answers. It never sees servers, keys or prompts, and it cannot change anything.
 */

/** The only answers a model can give */
export const ASSIST_CHOICES = Object.freeze({
    recommend: 'These setups clearly belong together.',
    possible: 'These setups could belong together.',
    separate: 'These setups should stay separate.',
});

/**
 * Creates exactly what would be sent. Profiles are numbered, and only the kinds of settings that differ are named.
 * @param {(import('./organize.js').ConnectionSuggestion|import('./organize.js').VariantSuggestion)[]} suggestions Suggestions found locally
 * @param {Record<string, any>[]} profiles Connection profiles
 * @param {object} [options] Options
 * @param {boolean} [options.includeNames] Whether the user agreed to send profile names. Names can be private.
 * @returns {{questions: {id: string, type: string, profiles: {label: string, name?: string, differs: string[]}[]}[], choices: string[]}} Data for the model
 */
export function createAssistRequest(suggestions, profiles, { includeNames = false } = {}) {
    const known = new Set(SETUP_FIELDS.map(field => field.key));
    const labels = new Map();
    const describe = (id, differs = []) => {
        if (!labels.has(id)) labels.set(id, `profile-${labels.size + 1}`);
        const name = includeNames ? profiles.find(profile => profile.id === id)?.name : undefined;
        return { label: labels.get(id), ...(name ? { name: String(name).slice(0, 100) } : {}), differs: differs.filter(key => known.has(key)) };
    };
    return {
        questions: suggestions.map((suggestion, index) => ({
            id: `question-${index + 1}`,
            type: suggestion.type,
            profiles: suggestion.type === 'variant'
                ? [describe(suggestion.base), ...suggestion.variants.map(x => describe(x.id, x.differences))]
                : suggestion.members.map(id => describe(id)),
        })),
        choices: Object.keys(ASSIST_CHOICES),
    };
}

/**
 * Reads the answer of a model. Anything that is not exactly one allowed choice for a known question is ignored.
 * @param {any} answer Answer, by question id
 * @param {(import('./organize.js').ConnectionSuggestion|import('./organize.js').VariantSuggestion)[]} suggestions The suggestions that were sent, in the same order
 * @param {string[]} currentIds Ids of the suggestions that still exist
 * @returns {Map<string, 'recommend'|'possible'|'separate'>} Valid answers by suggestion id
 */
export function readAssistAnswer(answer, suggestions, currentIds) {
    const result = new Map();
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return result;
    suggestions.forEach(({ id }, index) => {
        const key = `question-${index + 1}`;
        const choice = Object.hasOwn(answer, key) ? answer[key] : undefined;
        // The library may have changed while the model was thinking
        if (typeof choice === 'string' && Object.hasOwn(ASSIST_CHOICES, choice) && currentIds.includes(id)) {
            result.set(id, choice);
        }
    });
    return result;
}
