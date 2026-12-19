import { saveSettingsDebounced } from '../../../script.js';
import { DECISION_PROTOCOLS, getProfileKind, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { initProfileCommands, quietArgument, readJson, readNumber, readProfile, runCommand as runProfileCommand, suggestProfiles } from '../../connection-profiles/commands.js';
import { findProfile, getProfileById, saveProfile } from '../../connection-profiles/store.js';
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
import { deleteLocalModel, downloadLocalModel, getLocalModelStatus, getMemoryWarning, isLocalProfile, setLocalModelGpu } from './local.js';
import { listModelsOfProfile } from './models.js';
import { getActiveRoute, getPinnedProfileId, pinNextReply, ROUTE_OFF, ROUTE_SCOPES, setRoute, testRoute } from './routing.js';
import { selectConnectionProfile } from './selection.js';
import { evaluateDecisions, getDecisionCapabilities, getDecisionDiagnostics, listDecisionProfiles } from './service.js';
import { getDecisionSettings, setDefaultDecisionProfile } from './settings.js';
import { getWorldInfoDecisionReport } from './world-info.js';

/** Scripts write this to remove a selection, like in the Connection Manager. */
const NONE = '<None>';

const LOCAL_ACTIONS = Object.freeze({ download: () => downloadLocalModel(), delete: () => deleteLocalModel() });

const decisionProfiles = () => listDecisionProfiles().map(x => new SlashCommandEnumValue(x.name, null, enumTypes.name, enumIcons.server));
const profilesOfKind = (...kinds) => suggestProfiles(x => kinds.includes(getProfileKind(x)));
const runCommand = (args, work) => runProfileCommand(args, work, t`Decision`);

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
            throw new Error(selection.decision?.error?.message ?? t`The decision model did not choose a connection profile.`);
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

const profileArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'profile',
    description: t`decision profile to use. Default: the default decision profile`,
    typeList: [ARGUMENT_TYPE.STRING],
    enumProvider: decisionProfiles,
});
const timeoutArgument = () => SlashCommandNamedArgument.fromProps({ name: 'timeout', description: t`time limit in milliseconds`, typeList: [ARGUMENT_TYPE.NUMBER] });

export function initDecisionSlashCommands() {
    initProfileCommands();

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decide',
        callback: decideCallback,
        returns: t`the id of the chosen option, true or false, or the score. Empty if there is no answer.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'instruction', description: t`question about the text`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'type', description: t`kind of answer. Default: choice with options, score with levels, otherwise boolean`, typeList: [ARGUMENT_TYPE.STRING], enumList: Object.values(QUESTION_TYPES), forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'options', description: t`JSON list of option names, or of objects with id, label and description`, typeList: [ARGUMENT_TYPE.LIST] }),
            SlashCommandNamedArgument.fromProps({ name: 'levels', description: t`JSON list with the names of the levels, from lowest to highest`, typeList: [ARGUMENT_TYPE.LIST] }),
            SlashCommandNamedArgument.fromProps({ name: 'questions', description: t`JSON object of several questions by name`, typeList: [ARGUMENT_TYPE.DICTIONARY] }),
            SlashCommandNamedArgument.fromProps({ name: 'threshold', description: t`boolean: minimum probability from 0 to 1 for true. Requires a decision profile that reports probabilities`, typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'confidence', description: t`choice, score: minimum confidence from 0 to 1. Requires a decision profile that reports confidence`, typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'unknown', description: t`allow the answer unknown`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            profileArgument(),
            timeoutArgument(),
            SlashCommandNamedArgument.fromProps({ name: 'return', description: t`what to return. object includes the status, probabilities and error`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'pipe', enumList: slashCommandReturnHelper.enumList({ allowObject: true }), forceEnum: true }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`text to decide about`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        helpString: `
            <div>${t`Asks a decision model a question about a text and returns the answer.`}</div>
            <div>${t`Returns an empty string if there is no answer.`}</div>
            <div>
                <strong>${t`Examples:`}</strong>
                <ul>
                    <li><pre><code class="language-stscript">/decide instruction="Has the scene moved to a new location?" {{lastMessage}} | /if left={{pipe}} rule=eq right=true {: /echo New place :}</code></pre></li>
                    <li><pre><code class="language-stscript">/decide options=["combat","travel","dialogue"] instruction="What is happening?" {{lastMessage}}</code></pre></li>
                    <li><pre><code class="language-stscript">/decide levels=["calm","uneasy","tense","crisis"] instruction="How tense is the scene?" {{lastMessage}}</code></pre></li>
                    <li><pre><code class="language-stscript">/let key=q {"rain":{"type":"boolean","instruction":"Is it raining?"},"mood":{"type":"choice","instruction":"Which mood?","options":["happy","sad"]}} | /decide questions={{var::q}} {{lastMessage}}</code></pre></li>
                </ul>
            </div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decide-profile',
        callback: decideProfileCallback,
        returns: t`the id of the chosen connection profile. Empty if none was chosen.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'candidates', description: t`connection profiles to choose from: a JSON list of names or ids, or of objects with profileId and description`, typeList: [ARGUMENT_TYPE.LIST], isRequired: true }),
            SlashCommandNamedArgument.fromProps({ name: 'instruction', description: t`instruction for the decision model`, typeList: [ARGUMENT_TYPE.STRING] }),
            profileArgument(),
            timeoutArgument(),
            SlashCommandNamedArgument.fromProps({ name: 'return', description: t`what to return`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: 'id', enumList: ['id', 'name', 'object'], forceEnum: true }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`text to decide about`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        helpString: `
            <div>${t`Returns the connection profile a decision model chooses from the candidates.`}</div>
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
                if (id && !listDecisionProfiles().some(x => x.id === id)) throw new Error(t`"${name}" is not a decision profile.`);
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
            SlashCommandArgument.fromProps({ description: t`name of a decision profile, or ${NONE} to clear`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: () => [new SlashCommandEnumValue(NONE), ...decisionProfiles()] }),
        ],
        helpString: `<div>${t`Gets or sets the default decision profile.`}</div>`,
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
        returns: t`the model of the default decision profile`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'api', description: t`API, or the URL of a System One server. Default: the current API`, typeList: [ARGUMENT_TYPE.STRING], enumList: Object.keys(DECISION_SERVICES) }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`model name, or ${NONE} to clear. Default: the default model of the API`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: () => [new SlashCommandEnumValue(NONE), ...Object.values(DECISION_SERVICES).map(x => new SlashCommandEnumValue(x.model, x.label, enumTypes.name, enumIcons.server))],
            }),
        ],
        helpString: `
            <div>${t`Gets or sets the API and model of the default decision profile. Set the API key with /decision-key.`}</div>
            <div>
                <strong>${t`Examples:`}</strong>
                <ul>
                    <li><pre><code class="language-stscript">/decision-model api=openai gpt-6-luna</code></pre></li>
                    <li><pre><code class="language-stscript">/decision-model api=jev</code></pre></li>
                </ul>
            </div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decision-model-list',
        callback: async (args, value) => await runCommand(args, async signal => JSON.stringify((await listModelsOfProfile(readProfile(value), signal)).map(x => x.id))),
        returns: t`JSON list of model names`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a decision profile. Default: the default decision profile`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: profilesOfKind(PROFILE_KINDS.DECISION) }),
        ],
        helpString: `<div>${t`Lists the models available for a decision profile.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decision-model-local',
        callback: async (args, value) => await runCommand(args, async () => {
            const action = String(value ?? '').trim().toLowerCase();
            if (action && !Object.hasOwn(LOCAL_ACTIONS, action)) throw new Error(t`Unknown action. Use ${Object.keys(LOCAL_ACTIONS).join(', ')}.`);
            const gpu = String(args.gpu ?? '').trim();
            if (gpu) setLocalModelGpu(isTrueBoolean(gpu));
            const status = await (LOCAL_ACTIONS[action] ?? getLocalModelStatus)();
            const warning = action === 'download' ? getMemoryWarning(status) : '';
            if (warning && !isTrueBoolean(String(args.quiet ?? ''))) toastr.warning(warning, t`Decision`);
            return status.progress ? 'downloading' : status.installed ? 'downloaded' : status.supported ? 'missing' : 'unsupported';
        }),
        returns: 'downloaded | downloading | missing | unsupported',
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'gpu', description: t`run the local model on the GPU. Requires about 1.4 GB of video memory`, typeList: [ARGUMENT_TYPE.BOOLEAN], enumList: commonEnumProviders.boolean('trueFalse')() }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`action to run. Default: return the state`, typeList: [ARGUMENT_TYPE.STRING], enumList: Object.keys(LOCAL_ACTIONS), forceEnum: true }),
        ],
        helpString: `<div>${t`Downloads or deletes the local decision model and returns its state. Requires about 2 GB of memory. Select it with <code>/decision-model api=local</code>.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'profile-save',
        callback: profileSaveCallback,
        returns: t`the name of the profile`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'kind', description: t`kind of a new profile`, typeList: [ARGUMENT_TYPE.STRING], enumList: [PROFILE_KINDS.DECISION, PROFILE_KINDS.ADAPTIVE], forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'protocol', description: t`decision profile: API protocol. Default: systemone`, typeList: [ARGUMENT_TYPE.STRING], enumList: Object.values(DECISION_PROTOCOLS), forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'url', description: t`decision profile: server URL. Not needed for openai and local`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'model', description: t`decision profile: model name`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'description', description: t`when to use this profile`, typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'data', description: t`all other fields as a JSON object`, typeList: [ARGUMENT_TYPE.DICTIONARY] }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of the profile`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true, enumProvider: profilesOfKind(PROFILE_KINDS.DECISION, PROFILE_KINDS.ADAPTIVE) }),
        ],
        helpString: `
            <div>${t`Creates or updates a decision profile or an adaptive profile. Use <code>/profile-create</code> for other profiles.`}</div>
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
        name: 'decision-info',
        callback: async (args, value) => await runCommand(args, async () => {
            const id = readProfile(value) ?? getDecisionSettings().profileId;
            const profile = getProfileById(id ?? '');
            return JSON.stringify({
                profile: profile && { id: profile.id, name: profile.name, kind: getProfileKind(profile) },
                capabilities: getDecisionCapabilities(id || undefined),
                requests: getDecisionDiagnostics(),
                worldInfo: getWorldInfoDecisionReport(),
            });
        }),
        returns: t`an object with profile, capabilities, requests and worldInfo`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a decision profile. Default: the default decision profile`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: decisionProfiles }),
        ],
        helpString: `<div>${t`Returns the capabilities of a decision profile, the decision requests since the page was loaded, and the World Info decisions of the last reply.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'decision-key',
        callback: async (args, value) => await runCommand(args, async () => {
            const profile = getProfileById(readProfile(value) ?? getDecisionSettings().profileId);
            if (!profile || getProfileKind(profile) !== PROFILE_KINDS.DECISION || isLocalProfile(profile)) throw new Error(t`Not a decision profile. Name a decision profile or set a default one.`);
            await openKeyManagerDialog(getProviderKeyName(profile.url));
            return '';
        }),
        returns: t`nothing`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a decision profile. Default: the default decision profile`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: profilesOfKind(PROFILE_KINDS.DECISION) }),
        ],
        helpString: `<div>${t`Opens the API key manager for a decision profile.`}</div>`,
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
        returns: t`the name of the active adaptive profile`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'scope', description: t`where to set it. Priority: chat, character, group, global`, typeList: [ARGUMENT_TYPE.STRING], defaultValue: ROUTE_SCOPES.GLOBAL, enumList: Object.values(ROUTE_SCOPES), forceEnum: true }),
            SlashCommandNamedArgument.fromProps({ name: 'swipe', description: t`profile for swipes and regenerations: keep the previous one (preserve) or choose again (reroute)`, typeList: [ARGUMENT_TYPE.STRING], enumList: ['preserve', 'reroute'], forceEnum: true }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of an adaptive profile, off to use the selected profile, or ${NONE} to use the wider scope`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: () => [new SlashCommandEnumValue(ROUTE_OFF), new SlashCommandEnumValue(NONE), ...profilesOfKind(PROFILE_KINDS.ADAPTIVE)()] }),
        ],
        helpString: `<div>${t`Gets or sets the adaptive profile that chooses the profile for each reply.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'route-pin',
        callback: async (args, value) => await runCommand(args, async () => {
            const name = String(value ?? '').trim();
            if (name) pinNextReply(name === NONE ? '' : readProfile(name));
            return getProfileById(getPinnedProfileId())?.name ?? '';
        }),
        returns: t`the name of the connection profile for the next reply`,
        namedArgumentList: [quietArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of a connection profile, or ${NONE} to clear`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: () => [new SlashCommandEnumValue(NONE), ...profilesOfKind(PROFILE_KINDS.COMPLETION)()] }),
        ],
        helpString: `<div>${t`Sets the connection profile for the next reply only.`}</div>`,
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'route-test',
        callback: async (args, value) => await runCommand(args, async signal =>
            JSON.stringify(await testRoute({ routeId: readProfile(value), live: isTrueBoolean(String(args.live ?? '')), signal }))),
        returns: t`the test result as JSON`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'live', description: t`send a request to the decision model. May incur API costs`, typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false', enumList: commonEnumProviders.boolean('trueFalse')() }),
            quietArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`name of an adaptive profile. Default: the active one`, typeList: [ARGUMENT_TYPE.STRING], enumProvider: profilesOfKind(PROFILE_KINDS.ADAPTIVE) }),
        ],
        helpString: `<div>${t`Returns which candidates of an adaptive profile can be used for the next reply and what the decision model would receive.`}</div>`,
    }));
}
