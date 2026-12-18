const OUTLET_MACROS_ONLY = /^\s*(?:\{\{outlet::[^}]*\}\}\s*)+$/i;
const OUTLET_MACRO = /\{\{outlet::([^}]*)\}\}/gi;
const OUTLET_ROLE_NAMES = ['system', 'user', 'assistant'];

/**
 * @typedef {object} OutletFragment
 * @property {string} content
 * @property {number} role
 */

/**
 * @typedef {object} OutletFragmentGroup
 * @property {'system'|'user'|'assistant'} role
 * @property {string} content
 */

/**
 * Maps a world info role id onto a chat completion role.
 * @param {unknown} role
 * @returns {'system'|'user'|'assistant'}
 */
function outletRoleName(role) {
    const index = Number(role);
    return OUTLET_ROLE_NAMES[index] ?? 'system';
}

/**
 * A prompt follows outlet entry roles when its role is `outlet`.
 * @param {{ role?: string }|null|undefined} prompt
 * @returns {boolean}
 */
export function promptFollowsOutlet(prompt) {
    return prompt?.role === 'outlet';
}

/**
 * Returns the outlet keys when the prompt content is only outlet macros.
 * Macros may be separated by whitespace. Any other text keeps the prompt whole.
 * @param {unknown} content
 * @returns {string[]|null}
 */
export function parseOutletKeys(content) {
    if (typeof content !== 'string' || !OUTLET_MACROS_ONLY.test(content)) {
        return null;
    }

    /** @type {string[]} */
    const keys = [];
    for (const match of content.matchAll(OUTLET_MACRO)) {
        const key = match[1].trim();
        if (!key) {
            return null;
        }
        keys.push(key);
    }

    return keys.length > 0 ? keys : null;
}

/**
 * Groups outlet fragments in their existing order.
 * Consecutive fragments with the same role are joined with a newline when merge is on.
 * @param {OutletFragment[]|null|undefined} fragments
 * @param {{ merge?: boolean }} [options]
 * @returns {OutletFragmentGroup[]}
 */
export function groupOutletFragments(fragments, { merge = true } = {}) {
    /** @type {OutletFragmentGroup[]} */
    const groups = [];

    for (const fragment of fragments ?? []) {
        if (!fragment?.content) {
            continue;
        }

        const role = outletRoleName(fragment.role);
        const last = groups[groups.length - 1];
        if (merge && last && last.role === role) {
            last.content += '\n' + fragment.content;
        } else {
            groups.push({ role, content: fragment.content });
        }
    }

    return groups;
}
