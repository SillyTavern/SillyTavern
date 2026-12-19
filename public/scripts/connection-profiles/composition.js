import { buildSelectionOptions, resolveCandidates } from '../extensions/decision-models/candidates.js';
import { getProfileKind, isCompletionProfile, normalizeProfile, PROFILE_KINDS } from './model.js';

/**
 * Resolves what a Connection Profile amounts to together with the profiles that are stacked on top of it.
 * This module has no side effects. It saves nothing, applies nothing, and never changes what it is given.
 *
 * Everything in a stack is a profile. One that sets only a few settings changes only these, whatever is below it.
 * An adaptive profile in a stack stands for one of its candidates: the one a decision model chose for this reply, or the user, or its fallback.
 *
 * From lowest to highest priority: the connection that a profile shares with another one, its own settings, its stack in order, each with everything
 * it brings along, then what is in use on top for now, and manual changes. For every setting the last one that says something about it wins.
 *
 * Profiles saved by older versions have none of the fields below, and resolve to themselves.
 */

/** Choice of an adaptive profile in a stack when none of its candidates is used. Also the id of that option in a decision. */
export const NO_OPTION = 'none';

export const DEFAULT_STACK_INSTRUCTION = 'Choose the settings that fit the next reply best. Go by the description of each option.';

/**
 * @typedef {object} CompositionFields What a completion profile can have in addition to its saved settings
 * @property {StackedProfile[]} [stack] Profiles on top of this one. The last one is the highest.
 * @property {string} [connectionProfileId] Profile whose connection is used. Own settings win over it.
 * @property {Record<string, any>} [values] Own generation settings, which older versions do not save in a profile
 * @property {string[]} [onlyFor] Profiles on which this one is offered. It only shortens lists. Missing or empty: everywhere.
 */

/**
 * @typedef {object} StackedProfile
 * @property {string} id Id of this place. The same profile can be in several stacks, and in one stack more than once.
 * @property {string} profileId Completion or adaptive profile
 * @property {boolean} [enabled] Whether it is on when the stack is loaded. Missing: on.
 */

/**
 * @typedef {object} TemporaryLayers What is in use, but not saved in the profile
 * @property {Record<string, boolean>} [enabled] Stacked profiles that were turned on or off, by path
 * @property {Record<string, string>} [choices] Candidate for each adaptive profile by path, or `NO_OPTION`. In what is in use, it is the choice of the user, and no decision is made.
 * @property {StackedProfile[]} [stack] Profiles on top for now
 * @property {Record<string, any>} [values] Manual changes by setting
 * @property {'cc'|'tc'} [mode] Mode of the API, if the manual changes choose one
 */

/**
 * @typedef {object} CompositionIssue
 * @property {'profile_missing'|'profile_cycle'|'profile_kind'|'connection_missing'|'mode'|'preset_mode'|'custom_connection'|'other_server'|'unknown_setting'} code Stable code
 * @property {string} message Text for people
 * @property {string} path Entry the issue is about
 * @property {string} [key] Setting that is not used
 * @property {boolean} blocking Whether the result must not be used automatically
 */

/**
 * One place in a resolved stack. A profile that is used twice has two entries.
 * @typedef {object} CompositionEntry
 * @property {string} path Identifies this place in the stack
 * @property {'profile'|'connection'|'stacked'|'option'|'manual'} kind The resolved profile itself, the profile whose connection is used, a profile on top, a candidate of an adaptive profile, or manual changes
 * @property {string} name Name, empty for manual changes and missing profiles
 * @property {string} [profileId] The profile it stands for
 * @property {boolean} [onByDefault] Whether a stacked profile is on when the stack is loaded
 * @property {CompositionChoice} [choice] Only for an adaptive profile: what it can stand for
 * @property {'active'|'partial'|'overridden'|'disabled'|'missing'|'incompatible'} status Effect on the result
 * @property {number} active Number of values in effect. Everything but the resolved profile itself counts what it brings along.
 * @property {number} total Number of values, counted the same way
 * @property {Record<string, any>} values Its own values by setting
 * @property {CompositionIssue[]} issues Why it, or some of its values, cannot be used
 * @property {CompositionEntry[]} children Entries it brings along. The shared connection is below its own values, and the others are on top of them in this order.
 */

/**
 * @typedef {object} CompositionChoice
 * @property {{profileId: string, name: string, description: string, isUsable: boolean}[]} options What the user can choose from
 * @property {string} chosenId Candidate in use, or `NO_OPTION`
 * @property {'attempt'|'live'|'fallback'} chosenBy Whether it was chosen for one reply, by the user, or by nobody
 * @property {string} instruction What to decide
 * @property {string} decisionProfileId Profile that decides. Empty: the default decision profile.
 * @property {import('../extensions/decision-models/candidates.js').SelectionOption[]} offered What a decision model can choose from. Without a fallback, none of them is an option too.
 * @property {boolean} isOpen Whether a decision has to be made before a reply. With fewer than two options to offer, the fallback is used.
 */

/**
 * @typedef {object} ResolvedComposition
 * @property {CompositionEntry[]} entries The profile with its stack, what is on top for now, and manual changes, from lowest to highest priority
 * @property {Record<string, {value: any, path: string, overridden: {value: any, path: string}[]}>} fields For each setting the value in effect, its origin, and the values below it from highest to lowest. A missing setting follows the current setup.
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
    'top-p': { modes: ['cc', 'tc'], generation: true },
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
    'decision-profile': { modes: ['cc', 'tc'] },
});

/** A Custom connection saves these as one unit, so they are not separate settings of its profile */
export const CUSTOM_CONNECTION_KEYS = Object.freeze(['api', 'api-url', 'model', 'prompt-post-processing', 'additional-parameters', 'secret-id']);

/** Settings that only make sense for the API they were saved with */
const CONNECTION_KEYS = Object.freeze([...CUSTOM_CONNECTION_KEYS, 'custom-connection', 'proxy', 'openrouter-providers']);

/** Settings inside of a Custom connection that another entry may replace. Its server, key and parameters always stay together. */
export const CUSTOM_CONNECTION_FIELDS = Object.freeze({ 'model': 'custom_model', 'prompt-post-processing': 'custom_prompt_post_processing' });

const ISSUE_MESSAGES = Object.freeze({
    profile_missing: 'The profile does not exist.',
    profile_cycle: 'The profile contains itself.',
    profile_kind: 'The profile cannot write text.',
    connection_missing: 'The profile has no connection that could be shared.',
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
 * What a profile does with a setting.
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
    const known = Object.entries(PROFILE_SETTINGS)
        .filter(([key, { modes }]) => modes.includes(mode) && !(isUnit && CUSTOM_CONNECTION_KEYS.includes(key)))
        .map(([key, { generation }]) => [key, generation ? profile.values : profile])
        .filter(([key, source]) => getSettingEffect(source, key) !== 'keep')
        .map(([key, source]) => [key, source[key]]);
    // A setting of a newer version stays, so that it can be reported
    const unknown = Object.entries(profile.values ?? {}).filter(([key]) => !Object.hasOwn(PROFILE_SETTINGS, key));
    return Object.fromEntries([...known, ...unknown]);
}

/**
 * @param {Record<string, any>} [values] Manual changes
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

    /**
     * @param {any[]} profiles All saved profiles
     * @param {TemporaryLayers} live What is in use on top of the saved profile
     * @param {TemporaryLayers} [attempt] What is added for a single reply
     */
    constructor(profiles, live, attempt = {}) {
        this.all = profiles;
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
     * @param {CompositionEntry['kind']} kind What it is
     * @param {boolean} isOn Whether it has an effect
     * @param {string[]} parents Profiles it is in
     * @param {boolean} [isReachable] Whether it is on, or a decision can still turn it on
     * @returns {CompositionEntry} Entry with everything it brings along
     */
    readProfile(profileId, path, kind, isOn, parents, isReachable = isOn) {
        const profile = this.profiles.get(profileId);
        const isAdaptive = kind === 'stacked' && getProfileKind(profile) === PROFILE_KINDS.ADAPTIVE;
        const entry = createEntry(path, kind, profile?.name ?? '', isOn, { profileId });
        const code = !profile ? 'profile_missing' : parents.includes(profileId) ? 'profile_cycle' : !isAdaptive && !isCompletionProfile(profile) ? 'profile_kind' : null;
        if (code) return this.reject(entry, code);

        const chain = [...parents, profileId];
        if (isAdaptive) {
            this.readChoice(entry, normalizeProfile(profile), isOn, chain, isReachable);
            return entry;
        }
        if (profile.connectionProfileId) entry.children.push(this.readConnection(profile.connectionProfileId, path, isOn, [profileId]));
        entry.values = getOwnValues(profile);
        this.addLayer(entry, getProfileMode(profile), profile);
        entry.children.push(...this.readStack(profile.stack, path, isOn, chain, isReachable));
        return entry;
    }

    /**
     * @param {CompositionEntry} entry Entry that cannot be used at all
     * @param {CompositionIssue['code']} code Why
     * @returns {CompositionEntry} The entry
     */
    reject(entry, code) {
        this.addIssue(entry, code);
        if (entry.status !== 'disabled') entry.status = code === 'profile_missing' ? 'missing' : 'incompatible';
        return entry;
    }

    /**
     * @param {StackedProfile[]} [stack] Profiles on top of each other
     * @param {string} parentPath Place they are in
     * @param {boolean} isOn Whether this place has an effect
     * @param {string[]} chain Profiles they are in
     * @param {boolean} isReachable Whether this place is on, or a decision can still turn it on
     * @returns {CompositionEntry[]} Entries
     */
    readStack(stack = [], parentPath, isOn, chain, isReachable) {
        return stack.map(({ id, profileId, enabled = true }) => {
            const path = `${parentPath}/${id}`;
            const isEnabled = this.enabled[path] ?? enabled;
            const entry = this.readProfile(profileId, path, 'stacked', isOn && isEnabled, chain, isReachable && isEnabled);
            entry.onByDefault = enabled;
            return entry;
        });
    }

    /**
     * Reads only the connection of a profile. What is stacked on top of that profile stays there.
     * @param {string} profileId Profile whose connection is used
     * @param {string} parentPath Place of the profile that uses it
     * @param {boolean} isOn Whether it has an effect
     * @param {string[]} parents Profiles that use it
     * @returns {CompositionEntry} Entry
     */
    readConnection(profileId, parentPath, isOn, parents) {
        const profile = this.profiles.get(profileId);
        const entry = createEntry(`${parentPath}/connection`, 'connection', profile?.name ?? '', isOn, { profileId });
        const code = !profile ? 'profile_missing' : parents.includes(profileId) ? 'profile_cycle' : !isCompletionProfile(profile) ? 'profile_kind' : null;
        if (code) return this.reject(entry, code);

        const values = Object.entries(getOwnValues(profile)).filter(([key]) => CONNECTION_KEYS.includes(key));
        entry.values = Object.fromEntries(values);
        if (profile.connectionProfileId) entry.children.push(this.readConnection(profile.connectionProfileId, entry.path, isOn, [...parents, profileId]));
        // Without it, the request would go to whatever is selected at the moment
        else if (!entry.values.api && !entry.values['custom-connection']) return this.reject(entry, 'connection_missing');
        this.addLayer(entry, getProfileMode(profile), profile);
        return entry;
    }

    /**
     * @param {CompositionEntry} entry Entry of an adaptive profile
     * @param {import('./model.js').AdaptiveProfile} route The adaptive profile
     * @param {boolean} isOn Whether it has an effect
     * @param {string[]} chain Profiles that cannot be used here, because they would contain themselves
     * @param {boolean} isReachable Whether it is on, or a decision can still turn it on
     */
    readChoice(entry, route, isOn, chain, isReachable) {
        const { path } = entry;
        const inputs = route.candidates.map(candidate => ({ profileId: candidate.profileId, routeDescription: candidate.description }));
        const getExclusion = (profile) => chain.includes(profile.id) ? 'cycle' : null;
        const candidates = resolveCandidates(inputs, this.all, { isSupported: () => true, getExclusion, needsDescription: route.classes.length === 0 });
        const offered = buildSelectionOptions(candidates, route.classes);
        if (!route.fallbackProfileId && offered.length) {
            offered.push({ id: NO_OPTION, label: 'None of these', description: 'None of the other options fits.', profileId: NO_OPTION, classId: null });
        }

        const options = candidates.map(({ profileId, name, description, eligible, reason }) => ({ profileId, name, description, isUsable: eligible || reason === 'description_missing' }));
        const { fallbackProfileId } = route;
        if (fallbackProfileId && !options.some(option => option.profileId === fallbackProfileId)) {
            const fallback = this.profiles.get(fallbackProfileId);
            options.push({ profileId: fallbackProfileId, name: fallback?.name ?? '', description: '', isUsable: isCompletionProfile(fallback) && !chain.includes(fallbackProfileId) });
        }
        const isValid = (id) => id === NO_OPTION || options.some(option => option.profileId === id);
        const chosenBy = /** @type {const} */ (['attempt', 'live']).find(layer => isValid(this.choices[layer][path])) ?? 'fallback';
        const chosenId = chosenBy === 'fallback' ? fallbackProfileId || NO_OPTION : this.choices[chosenBy][path];
        const isUndecided = chosenBy === 'fallback' && offered.length > 1;

        entry.choice = {
            options, chosenId, chosenBy, offered,
            instruction: route.routingInstruction || DEFAULT_STACK_INSTRUCTION,
            decisionProfileId: route.decisionProfileId,
            isOpen: isReachable && isUndecided,
        };
        entry.children = options.map(({ profileId }) => {
            const isChosen = profileId === chosenId;
            const canBeChosen = isChosen || (isUndecided && offered.some(option => option.profileId === profileId));
            return this.readProfile(profileId, `${path}/${profileId}`, 'option', isOn && isChosen, chain, isReachable && canBeChosen);
        });
    }

    /**
     * @param {TemporaryLayers} temporary Profiles on top for now, and manual changes
     * @param {'live'|'attempt'} place Start of their paths
     * @returns {CompositionEntry[]} Entries
     */
    readTemporary(temporary, place) {
        const entries = this.readStack(temporary.stack, place, true, [], true);
        const values = getEffectiveValues(temporary.values);
        if (Object.keys(values).length) {
            const entry = createEntry(`${place}/manual`, 'manual', '', true);
            entry.values = values;
            entries.push(entry);
            this.addLayer(entry, temporary.mode ?? null);
        }
        return entries;
    }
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

    if (entry.kind !== 'profile') {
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
 * @returns {any} Profile without a stack
 */
function toFlatProfile(root, layers, fields, mode) {
    const result = structuredClone(root ?? {});
    delete result.stack;
    delete result.connectionProfileId;
    delete result.onlyFor;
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
 * Resolves a profile with its stack, and with what is in use on top of it.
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
        ...reader.readTemporary(live, 'live'),
        ...reader.readTemporary(attempt, 'attempt'),
    ];
    const { layers, issues } = reader;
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

    return { entries, fields, issues, isUsable: !issues.some(issue => issue.blocking), profile: toFlatProfile(root, layers, fields, final.mode) };
}

/**
 * Checks whether a profile can be used by another one. Run it before saving the reference.
 * @param {any[]} profiles All saved profiles
 * @param {string} parentId Profile that would use the other one
 * @param {string} childId Profile to use
 * @param {'stack'|'connection'} purpose Whether it goes on top, or only its connection is used
 * @returns {string[]|null} Ids from the parent back to itself, or null if there is no cycle
 */
export function findCycle(profiles, parentId, childId, purpose) {
    const byId = new Map(profiles.map(profile => [profile.id, profile]));
    const getNext = (profile) => purpose === 'connection'
        ? [profile?.connectionProfileId]
        : [...(profile?.stack ?? []).map(x => x.profileId), ...(profile?.candidates ?? []).map(x => x.profileId), profile?.fallbackProfileId];
    const visited = new Set();
    /** @type {(id: string, path: string[]) => string[]|null} */
    const search = (id, path) => {
        if (id === parentId) return [...path, id];
        if (visited.has(id)) return null;
        visited.add(id);
        for (const next of getNext(byId.get(id)).filter(Boolean)) {
            const found = search(next, [...path, id]);
            if (found) return found;
        }
        return null;
    };
    return search(childId, [parentId]);
}

/**
 * Finds the adaptive profiles in a stack for which a decision model has to choose before a reply is written. One that the user chose something for is not one of them.
 * Those that another decision may turn on are included, so that one request is enough for each decision profile.
 * Pass the `profileId` of each chosen option to `resolveComposition()` as `attempt.choices`, by path. Without a valid answer, the fallback is used.
 * @param {object} input Input. Nothing in it is changed.
 * @param {any[]} input.profiles All saved profiles
 * @param {string|null} [input.profileId] Profile that writes the reply. Null: only what is on top for now.
 * @param {TemporaryLayers} [input.live] What is in use on top of the saved profile
 * @returns {{path: string, name: string, instruction: string, decisionProfileId: string, options: import('../extensions/decision-models/candidates.js').SelectionOption[]}[]} One question for each of them
 */
export function getStackDecisions({ profiles, profileId = null, live = {} }) {
    /** @type {(entries: CompositionEntry[]) => CompositionEntry[]} */
    const flatten = (entries) => entries.flatMap(entry => [entry, ...flatten(entry.children)]);
    return flatten(resolveComposition({ profiles, profileId, live }).entries)
        .filter(({ choice }) => choice?.isOpen)
        .map(({ path, name, choice: { instruction, decisionProfileId, offered } }) => ({ path, name, instruction, decisionProfileId, options: offered }));
}
