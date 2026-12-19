import { saveSettingsDebounced } from '../../../script.js';
import { DECISION_PROTOCOLS, getProfileKind, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { deleteProfile, findProfile, getProfileById, getProfiles, listProfileMetadata, saveProfile, setProfileDescription } from '../../connection-profiles/store.js';
import { t } from '../../i18n.js';
import { getProviderKeyName } from '../../provider-requests.js';
import { openKeyManagerDialog } from '../../secrets.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue, enumTypes } from '../../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { slashCommandReturnHelper } from '../../slash-commands/SlashCommandReturnHelper.js';
import { isTrueBoolean } from '../../utils.js';
import { QUESTION_TYPES } from './contract.js';
import { DECISION_SERVICES, selectDecisionModel } from './connection.js';
import { getActiveRoute, getPinnedProfileId, pinNextReply, ROUTE_OFF, ROUTE_SCOPES, setRoute, testRoute } from './routing.js';
import { selectConnectionProfile } from './selection.js';
import { evaluateDecisions, listDecisionProfiles } from './service.js';
import { getDecisionSettings, setDefaultDecisionProfile } from './settings.js';

/** Scripts write this to remove a selection, like in the Connection Manager. */
const NONE = '<None>';

const decisionProfiles = () => listDecisionProfiles().map(x => new SlashCommandEnumValue(x.name, null, enumTypes.name, enumIcons.server));
const profilesOfKind = (...kinds) => () => listProfileMetadata().filter(x => kinds.includes(x.kind)).map(x => new SlashCommandEnumValue(x.name, x.description || null, enumTypes.name, enumIcons.server));

/**
 * Gets the profile a script author named. Only the id or the exact name counts.
 * @param {any} value Id or name
 * @returns {string|undefined} Profile id, or undefined if none was given
 */
function readProfile(value) {
    const name = String(value ?? '').trim();
    if (!name) return undefined;
    const profile = findProfile(name);
    if (!profile) throw new Error(t`There is no connection profile with the name "${name}".`);
    return profile.id;
}

/**
 * @param {any} value Argument
 * @param {string} name Name of the argument, for the message
 * @returns {any} Parsed JSON, or undefined if the argument is empty
 */
function readJson(value, name) {
    const text = String(value ?? '').trim();
    if (!text) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        throw new Error(t`The argument "${name}" must be JSON.`);
    }
}

/**
 * @param {any} value Argument
 * @param {string} name Name of the argument, for the message
 * @returns {number|undefined} Number, or undefined if the argument is empty
 */
function readNumber(value, name) {
    const text = String(value ?? '').trim();
    if (!text) return undefined;
    const number = Number(text);
    if (!Number.isFinite(number)) throw new Error(t`The argument "${name}" must be a number.`);
    return number;
}

/**
 * Runs the work of a command. A failure shows a message and returns an empty text, so a script can tell it from every answer.
 * @param {any} args Named arguments of the command
 * @param {(signal: AbortSignal) => Promise<string>} work Work to do
 * @returns {Promise<string>} Result for the pipe
 */
async function runCommand(args, work) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    args._abortController?.addEventListener('abort', onAbort);
    try {
        return await work(controller.signal);
    } catch (error) {
        console.warn('Decision command failed', error);
        if (!isTrueBoolean(String(args.quiet ?? ''))) toastr.warning(error.message, t`Decision`);
        return '';
    } finally {
        args._abortController?.removeEventListener('abort', onAbort);
    }
}

/**
 * @param {import('./contract.js').DecisionAnswer} answer Answer
 * @returns {string|number|boolean|null} Plain value, or null without an answer
 */
const getPlainValue = answer => answer.status === 'ok' ? answer.value : null;

/**
 * @param {any} args Named arguments
 * @param {any} value State
 * @returns {Promise<string>} Answer
 */
async function decideCallback(args, value) {
    return await runCommand(args, async signal => {
        const batch = readJson(args.questions, 'questions');
        const questions = batch ?? {
            answer: {
                type: String(args.type ?? '').trim() || (args.options ? QUESTION_TYPES.CHOICE : args.levels ? QUESTION_TYPES.SCORE : QUESTION_TYPES.BOOLEAN),
                instruction: String(args.instruction ?? ''),
                options: readJson(args.options, 'options'),
                levels: readJson(args.levels, 'levels'),
                threshold: readNumber(args.threshold, 'threshold'),
                minConfidence: readNumber(args.confidence, 'confidence'),
                allowUnknown: isTrueBoolean(String(args.unknown ?? '')),
            },
        };
        const result = await evaluateDecisions({ state: String(value ?? ''), questions, profileId: readProfile(args.profile), timeout: readNumber(args.timeout, 'timeout'), signal, consumer: 'stscript' });

        const wantsObject = args.return === 'object';
        if (!wantsObject && result.error && result.status !== 'cancelled') {
            // With several questions, the ones that have an answer are still returned.
            if (!batch) throw new Error(result.error.message);
            if (!isTrueBoolean(String(args.quiet ?? ''))) toastr.warning(result.error.message, t`Decision`);
        }
        if (wantsObject) return JSON.stringify(batch ? result : { ...result, answer: result.answers.answer });
        const plain = batch ? Object.fromEntries(Object.entries(result.answers).map(([id, answer]) => [id, getPlainValue(answer)])) : getPlainValue(result.answers.answer) ?? '';
        return await slashCommandReturnHelper.doReturn(args.return ?? 'pipe', typeof plain === 'object' ? plain : String(plain), { objectToStringFunc: x => JSON.stringify(x) });
    });
}

/**
 * @param {any} args Named arguments
 * @param {any} value State
 * @returns {Promise<string>} Id or name of the chosen profile
 */
async function decideProfileCallback(args, value) {
    return await runCommand(args, async signal => {
        const candidates = readJson(args.candidates, 'candidates');
        if (!Array.isArray(candidates)) throw new Error(t`The argument "${'candidates'}" must be a JSON list.`);
        const selection = await selectConnectionProfile({ state: String(value ?? ''), candidates, instruction: String(args.instruction ?? ''), decisionProfileId: readProfile(args.profile), timeout: readNumber(args.timeout, 'timeout'), signal, consumer: 'stscript' });
        if (args.return === 'object') return JSON.stringify(selection);
        if (selection.status !== 'selected') {
            if (selection.decision?.status === 'cancelled') return '';
            throw new Error(selection.decision?.error?.message ?? t`None of the connection profiles could be chosen.`);
        }
        return args.return === 'name' ? getProfileById(selection.profileId)?.name ?? '' : selection.profileId;
    });
}

/**
 * Creates or changes a decision profile or an adaptive profile. References can be given as names.
 * @param {any} args Named arguments
 * @param {any} value Name of the profile
 * @returns {Promise<string>} Name of the profile
 */
async function profileSaveCallback(args, value) {
    return await runCommand(args, async () => {
        const data = readJson(args.data, 'data') ?? {};
        const name = String(value ?? '').trim() || data.name;
        const existing = findProfile(name);
        for (const key of ['kind', 'protocol', 'url', 'model', 'description']) {
            if (args[key] !== undefined) data[key] = String(args[key]);
        }
        const toId = reference => typeof reference === 'string' ? findProfile(reference)?.id ?? reference : reference;
        for (const key of ['decisionProfileId', 'fallbackProfileId']) {
            if (data[key]) data[key] = toId(data[key]);
        }
        if (Array.isArray(data.candidates)) data.candidates = data.candidates.map(x => typeof x === 'string' ? toId(x) : { ...x, profileId: toId(x?.profileId) });
        if (Array.isArray(data.classes)) data.classes = data.classes.map(x => ({ ...x, profileIds: (Array.isArray(x?.profileIds) ? x.profileIds : []).map(toId) }));
        // An id in the data is not used: a script that was shared must not change an unrelated profile.
        return (await saveProfile({ ...data, name: existing?.name ?? name, id: existing?.id })).name;
    });
}

const quietArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'quiet',
    description: t`do not show a message if it fails`,
    typeList: [ARGUMENT_TYPE.BOOLEAN],
    defaultValue: 'false',
    enumList: commonEnumProviders.boolean('trueFalse')(),
});
const profileArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'profile',
    description: t`connection profile that decides. Default: the default decision profile`,
    typeList: [ARGUMENT_TYPE.STRING],
    enumProvider: decisionProfiles,
});
const timeoutArgument = () => SlashCommandNamedArgument.fromProps({ name: 'timeout', description: t`time limit in milliseconds`, typeList: [ARGUMENT_TYPE.NUMBER] });

export function initDecisionSlashCommands() {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decide',
        callback: decideCallback,
        returns: t`the id of the chosen option, true or false, or the score. Empty if there is no answer.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'instruction', description: t`what to decide about the text`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'type', description: t`kind of answer. Default: choice with options, score with levels, otherwise boolean`, typeList: [ARGUMENT_TYPE.STRING], enumList: Object.values(QUESTION_TYPES), forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'options', description: t`what can be chosen: a JSON list of names, or of objects with id, label and description`, typeList: [ARGUMENT_TYPE.LIST] }),
            SlashCommandNamedArgument.fromProps({ name: 'levels', description: t`JSON list with the names of the levels, from lowest to highest`, typeList: [ARGUMENT_TYPE.LIST] }),
            SlashCommandNamedArgument.fromProps({ name: 'questions', description: t`several questions about the same text: a JSON object of questions by name`, typeList: [ARGUMENT_TYPE.DICTIONARY] }),
            SlashCommandNamedArgument.fromProps({ name: 'threshold', description: t`likelihood from 0 to 1 from which the answer is true. Not every connection reports one`, typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'confidence', description: t`certainty from 0 to 1 a choice or score must have. Not every connection reports one`, typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'unknown', description: t`let the model say that it cannot tell`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            profileArgument(),
            timeoutArgument(),
            SlashCommandNamedArgument.fromProps({ name: 'return', description: t`what to return. An object also has the status, the likelihoods and the error`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'pipe', enumList: slashCommandReturnHelper.enumList({ allowObject: true }), forceEnum: true }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`text to decide about`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        helpString: `
            <div>${t`Asks a decision model a question about a text. The model can only pick from the answers you define, and what happens next is up to your script.`}</div>
            <div>${t`If there is no answer, the result is empty. That is not the same as false.`}</div>
            <div>
                <strong>${t`Examples:`}</strong>
                <ul>
                    <li><pre><code class="language-stscript">/decide instruction="Has the scene moved to a new location?" {{lastMessage}} | /if left={{pipe}} rule=eq right=true {: /echo New place :}</code></pre></li>
                    <li><pre><code class="language-stscript">/decide options=["combat","travel","dialogue"] instruction="What is happening?" {{lastMessage}}</code></pre></li>
                    <li><pre><code class="language-stscript">/decide levels=["calm","uneasy","tense","crisis"] instruction="How tense is the scene?" {{lastMessage}}</code></pre></li>
                    <li><pre><code class="language-stscript">/decide questions={"rain":{"type":"boolean","instruction":"Is it raining?"},"mood":{"type":"choice","instruction":"Which mood?","options":["happy","sad"]}} {{lastMessage}}</code></pre></li>
                </ul>
            </div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decide-profile',
        callback: decideProfileCallback,
        returns: t`the id of the chosen connection profile. Empty if none was chosen.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'candidates', description: t`connection profiles to choose from: a JSON list of names or ids, or of objects with profileId and description`, typeList: [ARGUMENT_TYPE.LIST], isRequired: true }),
            SlashCommandNamedArgument.fromProps({ name: 'instruction', description: t`what to decide`, typeList: [ARGUMENT_TYPE.STRING] }),
            profileArgument(),
            timeoutArgument(),
            SlashCommandNamedArgument.fromProps({ name: 'return', description: t`what to return`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'id', enumList: ['id', 'name', 'object'], forceEnum: true }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`text to decide about`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        helpString: `
            <div>${t`Lets a decision model choose one of the given connection profiles by their descriptions. The profile is only returned, not selected.`}</div>
            <div>
                <strong>${t`Example:`}</strong>
                <pre><code class="language-stscript">/decide-profile candidates=["Fast",{"profileId":"Quality","description":"Only for emotional climaxes"}] {{lastMessage}}</code></pre>
            </div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decision-profile',
        callback: async (args, value) => await runCommand(args, async () => {
            const name = String(value ?? '').trim();
            if (name) {
                const id = name === NONE ? '' : readProfile(name);
                if (id && !listDecisionProfiles().some(x => x.id === id)) throw new Error(t`The connection profile "${name}" cannot answer decisions.`);
                await setDefaultDecisionProfile(id);
            }
            return getProfileById(getDecisionSettings().profileId)?.[args.return === 'id' ? 'id' : 'name'] ?? '';
        }),
        returns: t`the name of the default decision profile`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'return', description: t`what to return`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'name', enumList: ['name', 'id'], forceEnum: true }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a connection profile, or ${NONE}`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: () => [new SlashCommandEnumValue(NONE), ...decisionProfiles()] }),
        ],
        helpString: `<div>${t`Gets or sets the connection that answers decisions, for every feature that has none of its own. The active connection is never used instead.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decision-model',
        callback: async (args, value) => await runCommand(args, async () => {
            const api = String(args.api ?? '').trim();
            const model = String(value ?? '').trim();
            if (model === NONE) await setDefaultDecisionProfile('');
            else if (api || model) await selectDecisionModel({ api, model });
            return getProfileById(getDecisionSettings().profileId)?.model ?? '';
        }),
        returns: t`the model that answers decisions, or nothing if none is selected`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'api', description: t`API of the model, or the full address of a System One server. Default: the current one`, typeList: [ARGUMENT_TYPE.STRING], enumList: Object.keys(DECISION_SERVICES) }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`model name, or ${NONE}. Default for a named API: its usual model`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: () => [new SlashCommandEnumValue(NONE), ...Object.values(DECISION_SERVICES).map(x => new SlashCommandEnumValue(x.model, x.label, enumTypes.name, enumIcons.server))],
            }),
        ],
        helpString: `
            <div>${t`Gets or sets the API and the model that answer decisions. The API key is saved once, with /decision-key. Connection Profiles remember the choice when you save or update them.`}</div>
            <div>
                <strong>${t`Examples:`}</strong>
                <ul>
                    <li><pre><code class="language-stscript">/decision-model api=openai gpt-6-luna</code></pre></li>
                    <li><pre><code class="language-stscript">/decision-model api=jev</code></pre></li>
                </ul>
            </div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-save',
        callback: profileSaveCallback,
        returns: t`the name of the profile`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'kind', description: t`kind of a new profile`, typeList: [ARGUMENT_TYPE.STRING], enumList: [PROFILE_KINDS.DECISION, PROFILE_KINDS.ADAPTIVE], forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'protocol', description: t`decision: what the server speaks. Default for a new profile: systemone`, typeList: [ARGUMENT_TYPE.STRING], enumList: Object.values(DECISION_PROTOCOLS), forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'url', description: t`decision: full address of the server. Not needed for openai`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'model', description: t`decision: model name`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'description', description: t`when to use this connection`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'data', description: t`all other fields as a JSON object`, typeList: [ARGUMENT_TYPE.DICTIONARY] }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: profilesOfKind(PROFILE_KINDS.DECISION, PROFILE_KINDS.ADAPTIVE) }),
        ],
        helpString: `
            <div>${t`Creates a decision profile or an adaptive profile, or changes the given fields of an existing one. Profiles that write text are created with <code>/profile-create</code>.`}</div>
            <div>
                <strong>${t`Examples:`}</strong>
                <ul>
                    <li><pre><code class="language-stscript">/profile-save kind=decision url=https://api.typesafe.ai/v1/systemone model=jev-latest Jev</code></pre></li>
                    <li><pre><code class="language-stscript">/profile-save kind=decision protocol=openai model=gpt-6-luna Luna</code></pre></li>
                    <li><pre><code class="language-stscript">/profile-save kind=adaptive data={"candidates":["Fast","Quality"],"fallbackProfileId":"Fast"} My Route</code></pre></li>
                </ul>
            </div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-delete',
        callback: async (args, value) => await runCommand(args, async () => {
            const profile = getProfileById(readProfile(value) ?? '');
            if (!profile) return '';
            await deleteProfile(profile.id);
            return profile.name;
        }),
        returns: t`the name of the deleted profile`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: profilesOfKind(PROFILE_KINDS.DECISION, PROFILE_KINDS.ADAPTIVE) }),
        ],
        helpString: `<div>${t`Deletes a decision profile or an adaptive profile. Other profiles are deleted in the Connection Manager.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-description',
        callback: async (args, value) => await runCommand(args, async () => {
            const id = readProfile(args.profile);
            if (!id) throw new Error(t`The argument "${'profile'}" is missing.`);
            const text = String(value ?? '').trim();
            if (text || isTrueBoolean(String(args.clear ?? ''))) await setProfileDescription(id, text);
            return getProfileById(id)?.description ?? '';
        }),
        returns: t`the description`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'profile', description: t`name of the profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: () => getProfiles().map(x => new SlashCommandEnumValue(x.name, null, enumTypes.name, enumIcons.server)) }),
            SlashCommandNamedArgument.fromProps({ name: 'clear', description: t`remove the description`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`when to use this connection`, typeList: [ARGUMENT_TYPE.STRING] }),
        ],
        helpString: `<div>${t`Gets or sets the description of a connection profile. A decision model that chooses between profiles goes by it.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decision-key',
        callback: async (args, value) => await runCommand(args, async () => {
            const profile = getProfileById(readProfile(value) ?? getDecisionSettings().profileId);
            if (!profile || getProfileKind(profile) !== PROFILE_KINDS.DECISION) throw new Error(t`Choose a decision profile. Other profiles use the key of their connection.`);
            await openKeyManagerDialog(getProviderKeyName(profile.url));
            return '';
        }),
        returns: t`nothing`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a decision profile. Default: the default decision profile`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: profilesOfKind(PROFILE_KINDS.DECISION) }),
        ],
        helpString: `<div>${t`Opens the saved keys for the server of a decision profile.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'route',
        callback: async (args, value) => await runCommand(args, async () => {
            const { routing } = getDecisionSettings();
            const swipe = String(args.swipe ?? '').trim();
            if (swipe) {
                if (!['preserve', 'reroute'].includes(swipe)) throw new Error(t`The argument "${'swipe'}" must be preserve or reroute.`);
                routing.swipe = /** @type {any} */ (swipe);
                saveSettingsDebounced();
            }
            const name = String(value ?? '').trim();
            if (name) setRoute(name === NONE ? '' : name === ROUTE_OFF ? ROUTE_OFF : readProfile(name), String(args.scope ?? '').trim() || undefined);
            return getProfileById(getActiveRoute()?.profileId)?.name ?? '';
        }),
        returns: t`the name of the adaptive profile that applies here, or nothing`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'scope', description: t`where to set it. The chat wins over the character, the character over the group, and the group over all chats.`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: ROUTE_SCOPES.GLOBAL, enumList: Object.values(ROUTE_SCOPES), forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'swipe', description: t`whether swipes and regenerated messages keep their connection or decide again`, typeList: [ARGUMENT_TYPE.STRING], enumList: ['preserve', 'reroute'], forceEnum: true }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of an adaptive profile, "off" for the selected connection, or ${NONE} to follow the wider scope`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: () => [new SlashCommandEnumValue(ROUTE_OFF), new SlashCommandEnumValue(NONE), ...profilesOfKind(PROFILE_KINDS.ADAPTIVE)()] }),
        ],
        helpString: `<div>${t`Gets or sets the adaptive profile, which lets a decision model choose the connection of each reply. The selected connection stays selected.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'route-pin',
        callback: async (args, value) => await runCommand(args, async () => {
            const name = String(value ?? '').trim();
            if (name) pinNextReply(name === NONE ? '' : readProfile(name));
            return getProfileById(getPinnedProfileId())?.name ?? '';
        }),
        returns: t`the name of the connection that writes the next reply, or nothing if none was chosen`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a connection profile, or ${NONE}`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: () => [new SlashCommandEnumValue(NONE), ...profilesOfKind(PROFILE_KINDS.COMPLETION)()] }),
        ],
        helpString: `<div>${t`Chooses the connection for the next reply only. No decision is made for it, and the selected connection stays selected.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'route-test',
        callback: async (args, value) => await runCommand(args, async signal =>
            JSON.stringify(await testRoute({ routeId: readProfile(value), live: isTrueBoolean(String(args.live ?? '')), signal }))),
        returns: t`what the adaptive profile would do for the next reply, as JSON`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'live', description: t`really ask the decision model. This may cost money. Without it, nothing is sent.`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of an adaptive profile. Default: the one that applies here`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: profilesOfKind(PROFILE_KINDS.ADAPTIVE) }),
        ],
        helpString: `<div>${t`Shows which connections of an adaptive profile can be used for the next reply, why the others cannot, and what the decision model would see. Nothing is written or changed.`}</div>`,
    }));
}
