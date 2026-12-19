import { getProfileDescription, isCompletionProfile } from './model.js';

/**
 * Resolves what a composed Connection Profile amounts to: included profiles, its own settings, switches, temporary overlays and manual changes.
 * This module has no side effects. It saves nothing, applies nothing, and never changes what it is given.
 *
 * From lowest to highest priority: included profiles in their order, each with everything it brings along, then the settings of the profile,
 * its switches that are on, overlays, and manual changes. For every setting the last one that says something about it wins.
 *
 * A group holds switches and included profiles of which at most one is on. The user chooses it, or a decision model does for each reply.
 * A choice changes what is on, never the order.
 *
 * Profiles saved by older versions have none of the fields below, and resolve to themselves.
 */

/** Choice of a group in which nothing is on. Also the id of that option in a decision. */
export const NO_OPTION = 'none';

export const DEFAULT_GROUP_INSTRUCTION = 'Choose the option that fits the next reply best. Go by the description of each option.';

/**
 * @typedef {object} CompositionFields What a completion profile can have in addition to its saved settings
 * @property {ProfileInclude[]} [includes] Profiles that are loaded before this one, in this order
 * @property {ProfileSwitch[]} [switches] Groups of settings that can be turned on and off
 * @property {ProfileGroup[]} [groups] Switches and included profiles of which only one is on at a time
 * @property {Record<string, any>} [values] Own generation settings, which older versions do not save in a profile
 */

/**
 * @typedef {object} ProfileGroup
 * @property {string} id Id within the profile
 * @property {string} name Name
 * @property {{entryId: string, description?: string}[]} options Ids of switches and includes of the same profile, and when to use each. Without a description, an included profile uses its own.
 * @property {string} [defaultId] Option that is on without a choice. Missing: none.
 * @property {boolean} [isOptional] Whether none of them is a choice too
 * @property {boolean} [byDecision] Whether a decision model chooses for each reply
 * @property {string} [instruction] What to decide. Missing: the built-in instruction.
 */

/**
 * @typedef {object} ProfileInclude
 * @property {string} id Id of this link. The same profile can be included in several places.
 * @property {string} profileId Included profile
 */

/**
 * @typedef {object} ProfileSwitch
 * @property {string} id Id within the profile
 * @property {string} name Name
 * @property {Record<string, any>} values Values by setting
 * @property {'cc'|'tc'} [mode] Mode of the API, if the switch chooses one
 * @property {boolean} [onByDefault] Whether it is on when the profile is loaded
 */

/**
 * @typedef {object} TemporaryLayers What is in use, but not saved in the profile
 * @property {Record<string, boolean>} [enabled] Switches that were turned on or off, by path
 * @property {Record<string, string>} [choices] Option for each group by path, or `NO_OPTION`. In what is in use, it is the choice of the user, and no decision is made.
 * @property {{id: string, profileId: string, enabled?: boolean}[]} [overlays] Profiles on top, in this order
 * @property {Record<string, any>} [values] Manual changes by setting
 * @property {'cc'|'tc'} [mode] Mode of the API, if the manual changes choose one
 */

/**
 * @typedef {object} CompositionIssue
 * @property {'profile_missing'|'profile_cycle'|'profile_kind'|'mode'|'preset_mode'|'custom_connection'|'other_server'|'unknown_setting'} code Stable code
 * @property {string} message Text for people
 * @property {string} path Entry the issue is about
 * @property {string} [key] Setting that is not used
 * @property {boolean} blocking Whether the result must not be used automatically
 */

/**
 * One place in a resolved stack. A profile that is included twice has two entries.
 * @typedef {object} CompositionEntry
 * @property {string} path Identifies this place in the stack
 * @property {'profile'|'include'|'switch'|'overlay'|'manual'} kind What it is
 * @property {string} name Name, empty for manual changes and missing profiles
 * @property {string} [profileId] The profile it stands for, or that holds the switch
 * @property {string} [switchId] Id of the switch
 * @property {boolean} [onByDefault] Whether a switch is on when the profile is loaded
 * @property {string} [groupPath] Group it belongs to
 * @property {'active'|'partial'|'overridden'|'disabled'|'missing'|'incompatible'} status Effect on the result
 * @property {number} active Number of values in effect. Included profiles and overlays count everything they bring along.
 * @property {number} total Number of values, counted the same way
 * @property {Record<string, any>} values Its own values by setting
 * @property {CompositionIssue[]} issues Why it, or some of its values, cannot be used
 * @property {CompositionEntry[]} children Entries it brings along, in the order they apply
 */

/**
 * One group in a resolved stack.
 * @typedef {object} CompositionGroup
 * @property {string} path Identifies this place in the stack
 * @property {string} profileId Profile that holds the group
 * @property {string} id Id within the profile
 * @property {string} name Name
 * @property {{id: string, path: string, name: string, description: string, isUsable: boolean}[]} options Options in the order of the group. Not usable means that it does not exist or cannot write text.
 * @property {string} chosenId Option that is on, or `NO_OPTION`
 * @property {'attempt'|'live'|'default'} chosenBy Whether it was chosen for one reply, by the user, or by nobody
 * @property {boolean} isOptional Whether none of them is a choice too
 * @property {boolean} byDecision Whether a decision model chooses for each reply
 * @property {string} instruction What to decide
 * @property {boolean} isReachable Whether it can matter: the profile that holds it is on, or a decision can still turn it on
 */

/**
 * @typedef {object} ResolvedComposition
 * @property {CompositionEntry[]} entries Entries from lowest to highest priority
 * @property {Record<string, {value: any, path: string, overridden: {value: any, path: string}[]}>} fields For each setting the value in effect, its origin, and the values below it from highest to lowest. A missing setting follows the current setup.
 * @property {CompositionGroup[]} groups All groups, also of included profiles
 * @property {CompositionIssue[]} issues All issues of entries that are on
 * @property {boolean} isUsable False if something is missing or broken, so that it must not be used automatically
 * @property {any} profile The result as one flat profile in the saved format. Omitted settings are missing. Generation settings are in `values`.
 */

/**
 * The settings a setup consists of. `modes` are the profile modes that know the setting. `canClear` means that an empty value has an effect of its own.
 * `generation` settings belong to the settings preset, and older versions do not save them in a profile.
 * @type {Readonly<Record<string, {modes: string[], canClear?: boolean, generation?: boolean}>>}
 */
export const PROFILE_SETTINGS = Object.freeze({
    'api': { modes: ['cc', 'tc'] },
    'custom-connection': { modes: ['cc'] },
    'api-url': { modes: ['cc', 'tc'] },
    'model': { modes: ['cc', 'tc'] },
    'secret-id': { modes: ['cc', 'tc'] },
    'proxy': { modes: ['cc'] },
    'openrouter-providers': { modes: ['cc'] },
    'prompt-post-processing': { modes: ['cc'], canClear: true },
    'additional-parameters': { modes: ['cc'], canClear: true },
    'preset': { modes: ['cc', 'tc'] },
    'reasoning-effort': { modes: ['cc'], generation: true },
    'temperature': { modes: ['cc', 'tc'], generation: true },
    'response-length': { modes: ['cc', 'tc'], generation: true },
    'streaming': { modes: ['cc', 'tc'], generation: true },
    'function-calling': { modes: ['cc'], generation: true },
    'web-search': { modes: ['cc'], generation: true },
    'sysprompt-state': { modes: ['tc'] },
    'sysprompt': { modes: ['tc'] },
    'instruct-state': { modes: ['tc'] },
    'instruct': { modes: ['tc'] },
    'context': { modes: ['tc'] },
    'tokenizer': { modes: ['tc'] },
    'reasoning-template': { modes: ['cc', 'tc'] },
    'stop-strings': { modes: ['cc', 'tc'], canClear: true },
    'start-reply-with': { modes: ['cc', 'tc'], canClear: true },
    'regex-preset': { modes: ['cc', 'tc'] },
});

/** A Custom connection saves these as one unit, so they are not separate settings of its profile */
export const CUSTOM_CONNECTION_KEYS = Object.freeze(['api', 'api-url', 'model', 'prompt-post-processing', 'additional-parameters', 'secret-id']);

/** Settings that only make sense for the API they were saved with */
const CONNECTION_KEYS = Object.freeze([...CUSTOM_CONNECTION_KEYS, 'custom-connection', 'proxy', 'openrouter-providers']);

/** Settings inside of a Custom connection that another entry may replace. Its server, key and parameters always stay together. */
const CUSTOM_CONNECTION_FIELDS = Object.freeze({ 'model': 'custom_model', 'prompt-post-processing': 'custom_prompt_post_processing' });

const ISSUE_MESSAGES = Object.freeze({
    profile_missing: 'The profile does not exist.',
    profile_cycle: 'The profile includes itself.',
    profile_kind: 'The profile cannot write text.',
    mode: 'The setting belongs to another type of API.',
    preset_mode: 'The preset belongs to another type of API.',
    custom_connection: 'The server, key and parameters of a Custom connection stay together.',
    other_server: 'The setting may contain a key for another server.',
    unknown_setting: 'The setting is not known. It may come from a newer version.',
});

/**
 * @param {any} profile Saved profile
 * @returns {'cc'|'tc'} Mode. Like when loading a profile, everything but Chat Completion is Text Completion.
 */
export function getProfileMode(profile) {
    return profile?.mode === 'cc' ? 'cc' : 'tc';
}

/**
 * What a profile, or the values of a switch, do with a setting.
 * @param {Record<string, any>} values Values by setting
 * @param {string} key Setting
 * @returns {'set'|'clear'|'keep'} Sets a value, clears the setting, or keeps whatever was there before
 */
export function getSettingEffect(values, key) {
    const value = values?.[key];
    const setting = PROFILE_SETTINGS[key];
    if (key === 'custom-connection') return value && value.excluded !== true ? 'set' : 'keep';
    // Off and zero are values
    if (setting?.generation) return value === undefined || value === null ? 'keep' : 'set';
    if (value === '' || (key === 'stop-strings' && value === '[]')) return setting?.canClear ? 'clear' : 'keep';
    // Older profiles hold "none" instead of an empty value
    if (key === 'prompt-post-processing' && value === 'none') return 'clear';
    return value ? 'set' : 'keep';
}

/**
 * @param {any} profile Saved profile
 * @returns {Record<string, any>} The settings the profile itself sets or clears
 */
function getOwnValues(profile) {
    const mode = getProfileMode(profile);
    const isUnit = Object.hasOwn(profile, 'custom-connection');
    return Object.fromEntries(Object.entries(PROFILE_SETTINGS)
        .filter(([key, { modes }]) => modes.includes(mode) && !(isUnit && CUSTOM_CONNECTION_KEYS.includes(key)))
        .map(([key, { generation }]) => [key, generation ? profile.values : profile])
        .filter(([key, source]) => getSettingEffect(source, key) !== 'keep')
        .map(([key, source]) => [key, source[key]]));
}

/**
 * @param {Record<string, any>} [values] Values of a switch, or manual changes
 * @returns {Record<string, any>} Those that set or clear something. Unknown settings stay, so that they can be reported.
 */
function getEffectiveValues(values = {}) {
    return Object.fromEntries(Object.entries(values).filter(([key]) => !Object.hasOwn(PROFILE_SETTINGS, key) || getSettingEffect(values, key) !== 'keep'));
}

/**
 * @param {string} mode Profile mode
 * @param {string|null} api API
 * @returns {string|null} Presets with the same result can be used for both. Null if it is not known.
 */
function getPresetFamily(mode, api) {
    if (mode === 'cc') return 'openai';
    if (!api) return null;
    if (api === 'kobold' || api === 'horde') return 'kobold';
    return api === 'novel' ? 'novel' : 'textgenerationwebui';
}

/**
 * Collects the entries of a stack, and a layer of values for each one that is on.
 */
class StackReader {
    /** @type {{entry: CompositionEntry, values: Record<string, any>, mode: 'cc'|'tc'|null, profile?: any}[]} From lowest to highest priority */
    layers = [];
    /** @type {CompositionIssue[]} */
    issues = [];
    /** @type {CompositionGroup[]} */
    groups = [];

    /**
     * @param {any[]} profiles All saved profiles
     * @param {TemporaryLayers} live What is in use on top of the saved profile
     * @param {TemporaryLayers} [attempt] What is added for a single reply
     */
    constructor(profiles, live, attempt = {}) {
        this.profiles = new Map(profiles.map(profile => [profile.id, profile]));
        this.enabled = { ...live.enabled, ...attempt.enabled };
        this.choices = { live: live.choices ?? {}, attempt: attempt.choices ?? {} };
    }

    /**
     * @param {CompositionEntry} entry Entry
     * @param {CompositionIssue['code']} code Code
     * @param {string} [key] Setting
     */
    addIssue(entry, code, key) {
        const issue = { code, message: ISSUE_MESSAGES[code], path: entry.path, ...(key ? { key } : {}), blocking: !key };
        entry.issues.push(issue);
        if (entry.status !== 'disabled') this.issues.push(issue);
    }

    /**
     * @param {CompositionEntry} entry Entry
     * @param {'cc'|'tc'|null} mode Mode the values were made for, null if it follows what is below
     * @param {any} [profile] Profile the values come from
     */
    addLayer(entry, mode, profile) {
        if (entry.status !== 'disabled') this.layers.push({ entry, values: entry.values, mode, profile });
    }

    /**
     * @param {string} profileId Profile
     * @param {string} path Place in the stack
     * @param {'profile'|'include'|'overlay'} kind What it is
     * @param {boolean} isOn Whether it has an effect
     * @param {string[]} parents Profiles it is in
     * @param {boolean} [isReachable] Whether it is on, or a decision can still turn it on
     * @returns {CompositionEntry} Entry with everything it brings along
     */
    readProfile(profileId, path, kind, isOn, parents, isReachable = isOn) {
        const profile = this.profiles.get(profileId);
        const entry = createEntry(path, kind, profile?.name ?? '', isOn, { profileId });
        const code = !profile ? 'profile_missing' : parents.includes(profileId) ? 'profile_cycle' : !isCompletionProfile(profile) ? 'profile_kind' : null;
        if (code) {
            this.addIssue(entry, code);
            if (isOn) entry.status = code === 'profile_missing' ? 'missing' : 'incompatible';
            return entry;
        }

        const chain = [...parents, profileId];
        const groups = (profile.groups ?? []).map(group => this.readGroup(profile, group, path, chain, isReachable));
        const findGroup = (id) => groups.find(group => group.options.some(option => option.id === id));
        for (const link of profile.includes ?? []) {
            const group = findGroup(link.id);
            const isChosen = !group || group.chosenId === link.id;
            const child = this.readProfile(link.profileId, `${path}/${link.id}`, 'include', isOn && isChosen, chain, isReachable && (isChosen || isOpen(group)));
            if (group) child.groupPath = group.path;
            entry.children.push(child);
        }
        entry.values = getOwnValues(profile);
        this.addLayer(entry, getProfileMode(profile), profile);
        for (const item of profile.switches ?? []) {
            const switchPath = `${path}/${item.id}`;
            const group = findGroup(item.id);
            const isSwitchedOn = group ? group.chosenId === item.id : this.enabled[switchPath] ?? item.onByDefault ?? false;
            const child = createEntry(switchPath, 'switch', item.name, isOn && isSwitchedOn, {
                profileId, switchId: item.id, onByDefault: item.onByDefault ?? false, ...(group ? { groupPath: group.path } : {}),
            });
            child.values = getEffectiveValues(item.values);
            entry.children.push(child);
            this.addLayer(child, item.mode ?? null);
        }
        return entry;
    }

    /**
     * @param {any} profile Profile that holds the group
     * @param {ProfileGroup} group Group
     * @param {string} parentPath Place of the profile in the stack
     * @param {string[]} chain Profiles that cannot be included here, because they would include themselves
     * @param {boolean} isReachable Whether the profile is on, or a decision can still turn it on
     * @returns {CompositionGroup} Group with the option that is on
     */
    readGroup(profile, group, parentPath, chain, isReachable) {
        const path = `${parentPath}/${group.id}`;
        const options = (group.options ?? []).map(({ entryId, description }) => {
            const item = profile.switches?.find(x => x.id === entryId);
            const target = this.profiles.get(profile.includes?.find(x => x.id === entryId)?.profileId);
            return {
                id: entryId,
                path: `${parentPath}/${entryId}`,
                name: item?.name ?? target?.name ?? '',
                description: description?.trim() || getProfileDescription(target),
                isUsable: Boolean(item || (target && isCompletionProfile(target) && !chain.includes(target.id))),
            };
        });
        const isValid = (id) => id === NO_OPTION || options.some(option => option.id === id);
        const chosenBy = /** @type {const} */ (['attempt', 'live']).find(layer => isValid(this.choices[layer][path])) ?? 'default';
        const saved = isValid(group.defaultId) ? group.defaultId : NO_OPTION;
        const result = {
            path, profileId: profile.id, id: group.id, name: group.name, options,
            chosenId: chosenBy === 'default' ? saved : this.choices[chosenBy][path], chosenBy,
            isOptional: group.isOptional ?? false, byDecision: group.byDecision ?? false, instruction: group.instruction?.trim() || DEFAULT_GROUP_INSTRUCTION, isReachable,
        };
        this.groups.push(result);
        return result;
    }

    /**
     * @param {TemporaryLayers} temporary Overlays and manual changes
     * @param {string} prefix Start of their paths
     * @returns {CompositionEntry[]} Entries
     */
    readTemporary(temporary, prefix) {
        const entries = (temporary.overlays ?? []).map(({ id, profileId, enabled }) => {
            const path = `${prefix}overlay:${id}`;
            return this.readProfile(profileId, path, 'overlay', this.enabled[path] ?? enabled ?? true, []);
        });
        const values = getEffectiveValues(temporary.values);
        if (Object.keys(values).length) {
            const entry = createEntry(`${prefix}manual`, 'manual', '', true);
            entry.values = values;
            entries.push(entry);
            this.addLayer(entry, temporary.mode ?? null);
        }
        return entries;
    }
}

/**
 * @param {CompositionGroup} group Group
 * @returns {{id: string, label: string, description: string}[]} What a decision model can choose from. Options without a description cannot be offered.
 */
function getDecisionOptions({ options, isOptional }) {
    const usable = options.filter(option => option.isUsable && option.description);
    return [
        ...usable.map(({ id, name, description }) => ({ id, label: name, description })),
        ...(isOptional && usable.length ? [{ id: NO_OPTION, label: 'None of these', description: 'None of the other options fits.' }] : []),
    ];
}

/**
 * @param {CompositionGroup} group Group
 * @returns {boolean} Whether a decision has to be made for it
 */
function isOpen(group) {
    return group.byDecision && group.chosenBy === 'default' && getDecisionOptions(group).length > 1;
}

/**
 * @param {string} path Path
 * @param {CompositionEntry['kind']} kind Kind
 * @param {string} name Name
 * @param {boolean} isOn Whether it has an effect
 * @param {Partial<CompositionEntry>} [more] More properties
 * @returns {CompositionEntry} Entry without values
 */
function createEntry(path, kind, name, isOn, more = {}) {
    return { path, kind, name, ...more, status: isOn ? 'active' : 'disabled', active: 0, total: 0, values: {}, issues: [], children: [] };
}

/**
 * Finds out for each layer which connection its values were made for. A layer that chooses another API, or brings a Custom connection, starts a new one.
 * @param {StackReader['layers']} layers Layers from lowest to highest priority
 * @param {'cc'|'tc'|null} startMode Mode until a layer chooses an API, null without a profile at the start
 * @returns {{id: string|null, api: string|null, url: string|undefined, isUnit: boolean, mode: 'cc'|'tc'|null}[]} Connection after each layer
 */
function trackConnections(layers, startMode) {
    let connection = { id: null, api: null, url: undefined, isUnit: false, mode: startMode };
    return layers.map(({ entry: { path }, values, mode }) => {
        // Without a profile at the start, the first one on top decides
        if (!connection.mode && mode) connection = { ...connection, mode };
        if (getSettingEffect(values, 'custom-connection') === 'set') {
            connection = { id: path, api: 'custom', url: undefined, isUnit: true, mode: 'cc' };
        } else if (values.api && (connection.isUnit || values.api !== connection.api)) {
            connection = { id: path, api: values.api, url: undefined, isUnit: false, mode: mode ?? connection.mode };
        }
        if (values['api-url'] && !connection.isUnit) connection = { ...connection, url: values['api-url'] };
        return connection;
    });
}

/**
 * @param {string} key Setting
 * @param {{mode: string|null, made: ReturnType<typeof trackConnections>[number]}} layer Mode and connection the value was made for
 * @param {ReturnType<typeof trackConnections>[number]} final Connection in effect
 * @returns {CompositionIssue['code']|'replaced'|null} Why the value has no effect, whatever the other layers say
 */
function getObstacle(key, { mode, made }, final) {
    const setting = Object.hasOwn(PROFILE_SETTINGS, key) ? PROFILE_SETTINGS[key] : null;
    if (!setting) return 'unknown_setting';
    if (CONNECTION_KEYS.includes(key)) {
        // A key, model or proxy must never end up at another provider
        if (made.id !== null && made.id !== final.id) return 'replaced';
        if (final.isUnit && CUSTOM_CONNECTION_KEYS.includes(key)) {
            if (made.id === null) return 'replaced';
            if (!Object.hasOwn(CUSTOM_CONNECTION_FIELDS, key)) return 'custom_connection';
        }
    }
    if (final.mode && !setting.modes.includes(final.mode)) return 'mode';
    if (key === 'preset' && final.mode) {
        const [own, used] = [getPresetFamily(mode ?? made.mode, made.api), getPresetFamily(final.mode, final.api)];
        if ((mode ?? made.mode) !== final.mode || (own && used && own !== used)) return 'preset_mode';
    }
    // Parameters can have request headers, and people put keys there. Some APIs use the address for a region instead of a server.
    if (['secret-id', 'additional-parameters'].includes(key) && made.url && made.url !== final.url && final.url?.includes('://')) return 'other_server';
    return null;
}

/**
 * Sets the status and the counts of an entry and everything in it.
 * @param {CompositionEntry} entry Entry
 * @param {ResolvedComposition['fields']} fields Values in effect
 */
function summarize(entry, fields) {
    entry.children.forEach(child => summarize(child, fields));
    const keys = Object.keys(entry.values);
    entry.total = keys.length;
    entry.active = entry.status === 'disabled' ? 0 : keys.filter(key => fields[key]?.path === entry.path).length;
    let unfit = entry.issues.filter(issue => issue.key).length;

    if (entry.kind === 'include' || entry.kind === 'overlay') {
        for (const child of entry.children.filter(x => x.status !== 'disabled')) {
            entry.total += child.total;
            entry.active += child.active;
            unfit += child.status === 'incompatible' ? child.total : 0;
        }
    }
    if (entry.status !== 'active' || entry.active === entry.total) return;
    if (entry.active > 0) entry.status = 'partial';
    else entry.status = unfit === entry.total ? 'incompatible' : 'overridden';
}

/**
 * Turns the result into one profile in the saved format, for everything that works with a single profile.
 * @param {any} root Saved profile at the start, or null
 * @param {StackReader['layers']} layers Layers
 * @param {ResolvedComposition['fields']} fields Values in effect
 * @param {'cc'|'tc'|null} mode Mode of the connection in effect
 * @returns {any} Profile without includes and switches
 */
function toFlatProfile(root, layers, fields, mode) {
    const result = structuredClone(root ?? {});
    delete result.includes;
    delete result.switches;
    delete result.groups;
    // Nothing from elsewhere: the saved profile is the result, with all its peculiarities.
    const rootLayer = layers.find(layer => layer.profile === root && layer.entry.kind === 'profile');
    if (root && Object.values(fields).every(field => field.path === rootLayer?.entry.path)) return result;

    for (const key of Object.keys(PROFILE_SETTINGS)) delete result[key];
    delete result.values;
    result.mode = mode ?? getProfileMode(root);
    for (const [key, { value }] of Object.entries(fields)) {
        if (PROFILE_SETTINGS[key].generation) (result.values ??= {})[key] = value;
        else result[key] = structuredClone(value);
    }
    // An excluded setting that comes from another profile has to be used
    if (Array.isArray(result.exclude)) result.exclude = result.exclude.filter(key => !fields[key]);

    const unit = fields['custom-connection'];
    if (unit) {
        // Older readers also find the parts of the unit in the profile itself
        const source = layers.find(layer => layer.entry.path === unit.path)?.profile ?? {};
        const mirrored = Object.fromEntries(CUSTOM_CONNECTION_KEYS.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
        Object.assign(result, { ...mirrored, api: 'custom', ...Object.fromEntries(Object.keys(CUSTOM_CONNECTION_FIELDS).filter(key => fields[key]).map(key => [key, fields[key].value])) });
        for (const [key, field] of Object.entries(CUSTOM_CONNECTION_FIELDS)) {
            if (!fields[key] || !result['custom-connection'].settings) continue;
            result['custom-connection'].settings[field] = getSettingEffect({ [key]: fields[key].value }, key) === 'clear' ? '' : fields[key].value;
        }
    } else if (!CONNECTION_KEYS.some(key => fields[key]) && layers.some(layer => layer.profile?.['custom-connection']?.excluded === true)) {
        // Keeps the current connection, even if the preset has one
        result['custom-connection'] = { version: 1, excluded: true };
    }
    return result;
}

/**
 * Resolves a profile with everything it includes, and with what is in use on top of it.
 * @param {object} input Input. Nothing in it is changed.
 * @param {any[]} input.profiles All saved profiles
 * @param {string|null} [input.profileId] Profile to resolve. Null: only the temporary layers.
 * @param {TemporaryLayers} [input.live] What is in use on top of the saved profile
 * @param {TemporaryLayers} [input.attempt] What is added for a single reply, above everything else
 * @returns {ResolvedComposition} The result, and where every value comes from
 */
export function resolveComposition({ profiles, profileId = null, live = {}, attempt = {} }) {
    const reader = new StackReader(profiles, live, attempt);
    const entries = [
        ...(profileId ? [reader.readProfile(profileId, profileId, 'profile', true, [])] : []),
        ...reader.readTemporary(live, ''),
        ...reader.readTemporary(attempt, 'attempt:'),
    ];
    const { layers, issues, groups } = reader;
    const root = profiles.find(profile => profile.id === profileId) ?? null;
    const startMode = root ? getProfileMode(root) : null;
    const connections = trackConnections(layers, startMode);
    const final = connections.at(-1) ?? { id: null, api: null, url: undefined, isUnit: false, mode: startMode };

    /** @type {ResolvedComposition['fields']} */
    const fields = {};
    layers.forEach(({ entry, values, mode }, index) => {
        for (const [key, value] of Object.entries(values)) {
            const obstacle = getObstacle(key, { mode, made: connections[index] }, final);
            if (obstacle === 'replaced') continue;
            if (obstacle) {
                reader.addIssue(entry, obstacle, key);
                continue;
            }
            const below = fields[key];
            fields[key] = { value, path: entry.path, overridden: below ? [{ value: below.value, path: below.path }, ...below.overridden] : [] };
        }
    });
    entries.forEach(entry => summarize(entry, fields));

    return { entries, fields, groups, issues, isUsable: !issues.some(issue => issue.blocking), profile: toFlatProfile(root, layers, fields, final.mode) };
}

/**
 * Checks whether a profile can be included. Run it before saving the link.
 * @param {any[]} profiles All saved profiles
 * @param {string} parentId Profile that would include the other one
 * @param {string} childId Profile to include
 * @returns {string[]|null} Ids from the parent back to itself, or null if there is no cycle
 */
export function findIncludeCycle(profiles, parentId, childId) {
    const byId = new Map(profiles.map(profile => [profile.id, profile]));
    const visited = new Set();
    /** @type {(id: string, path: string[]) => string[]|null} */
    const search = (id, path) => {
        if (id === parentId) return [...path, id];
        if (visited.has(id)) return null;
        visited.add(id);
        for (const link of byId.get(id)?.includes ?? []) {
            const found = search(link.profileId, [...path, id]);
            if (found) return found;
        }
        return null;
    };
    return search(childId, [parentId]);
}

/**
 * Finds the groups for which a decision model has to choose before a reply is written. A group in which the user chose something is not one of them.
 * Groups of profiles that another decision may turn on are included, so that one request is enough.
 * Pass the answers to `resolveComposition()` as `attempt.choices`. A group without a valid answer uses its default.
 * @param {object} input Input. Nothing in it is changed.
 * @param {any[]} input.profiles All saved profiles
 * @param {string|null} [input.profileId] Profile that writes the reply. Null: only the overlays.
 * @param {TemporaryLayers} [input.live] What is in use on top of the saved profile
 * @returns {{path: string, name: string, instruction: string, options: {id: string, label: string, description: string}[]}[]} One question for each group
 */
export function getDecisionGroups({ profiles, profileId = null, live = {} }) {
    return resolveComposition({ profiles, profileId, live }).groups
        .filter(group => group.isReachable && isOpen(group))
        .map(group => ({ path: group.path, name: group.name, instruction: group.instruction, options: getDecisionOptions(group) }));
}

/**
 * Checks a group. Run it before saving.
 * @param {ProfileGroup} group Group
 * @param {any} profile Profile that holds it
 * @param {any[]} profiles All saved profiles
 * @returns {{code: string, message: string}[]} What is wrong. Empty if the group can be saved.
 */
export function validateGroup(group, profile, profiles) {
    const ids = group.options.map(option => option.entryId);
    const own = new Set([...(profile.switches ?? []), ...(profile.includes ?? [])].map(entry => entry.id));
    const others = (profile.groups ?? []).filter(other => other.id !== group.id).flatMap(other => other.options.map(option => option.entryId));
    const hasDescription = ({ entryId, description }) => {
        const target = profile.includes?.find(link => link.id === entryId);
        return Boolean(description?.trim() || getProfileDescription(profiles.find(x => x.id === target?.profileId)));
    };
    return [
        !group.name?.trim() && { code: 'name_missing', message: 'The group has no name.' },
        ids.length < 2 && { code: 'options_missing', message: 'A group needs at least two options.' },
        (new Set(ids).size !== ids.length || ids.some(id => others.includes(id))) && { code: 'option_twice', message: 'An option can only be in one group, and only once.' },
        ids.some(id => !own.has(id)) && { code: 'option_missing', message: 'An option is not part of the profile anymore.' },
        group.defaultId && !ids.includes(group.defaultId) && { code: 'default_missing', message: 'The option to start with is not in the group.' },
        group.byDecision && !group.options.every(hasDescription) && { code: 'description_missing', message: 'The decision model needs to know when to use each option.' },
    ].filter(Boolean);
}
