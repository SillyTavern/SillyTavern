const OUTLET_MACROS_ONLY = /^\s*(?:\{\{\s*outlet\s*::\s*[^}]*\}\}\s*)+$/i;
const OUTLET_MACRO = /\{\{\s*outlet\s*::\s*([^}]*)\}\}/gi;
const OUTLET_ROLE_NAMES = ['system', 'user', 'assistant'];
const INJECTION_POSITION_ABSOLUTE = 1;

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
 * @typedef {object} OutletPromptMessage
 * @property {'system'|'user'|'assistant'} role
 * @property {string} content
 * @property {string} identifier
 */

/**
 * @typedef {object} OutletFollowResolution
 * @property {boolean} follows
 * @property {string[]|null} keys
 * @property {boolean} merge
 * @property {'content'|'position'|null} reason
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
 * Accepts `{{outlet::key}}` and the same form with inner whitespace.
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
 * Decides whether a prompt can split outlet entries into role messages.
 * Follow outlet requires a relative prompt whose content is only outlet macros.
 * `outlet_merge` defaults to true when unset.
 * @param {{ role?: string, content?: unknown, injection_position?: number, outlet_merge?: boolean }|null|undefined} prompt
 * @returns {OutletFollowResolution}
 */
export function resolveOutletFollow(prompt) {
    const merge = prompt?.outlet_merge !== false;

    if (!promptFollowsOutlet(prompt)) {
        return { follows: false, keys: null, merge, reason: null };
    }

    if (Number(prompt?.injection_position) === INJECTION_POSITION_ABSOLUTE) {
        return { follows: true, keys: null, merge, reason: 'position' };
    }

    const keys = parseOutletKeys(prompt?.content);
    if (!keys) {
        return { follows: true, keys: null, merge, reason: 'content' };
    }

    return { follows: true, keys, merge, reason: null };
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

/**
 * Turns grouped outlet fragments into chat messages.
 * Content always comes from the group, including when only one group remains.
 * A single group keeps the original prompt identifier; multiple groups use `source:i`.
 * @param {OutletFragmentGroup[]|null|undefined} groups
 * @param {string} source
 * @returns {OutletPromptMessage[]}
 */
export function buildOutletMessages(groups, source) {
    const list = groups ?? [];
    const single = list.length === 1;

    return list.map((group, index) => ({
        role: group.role,
        content: group.content,
        identifier: single ? source : `${source}:${index}`,
    }));
}
