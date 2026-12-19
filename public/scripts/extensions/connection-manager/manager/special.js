import { normalizeProfile, resolveProfileDescription, validateProfile } from '../../../connection-profiles/model.js';
import { DEFAULT_STACK_INSTRUCTION } from '../../../connection-profiles/composition.js';
import { DEFAULT_SELECTION_INSTRUCTION } from '../../decision-models/candidates.js';
import { ROUTE_OFF, ROUTE_SCOPES } from '../../decision-models/routing.js';
import { getDecisionSettings, isDecisionModelsEnabled } from '../../decision-models/settings.js';
import { t, translate } from '../../../i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../popup.js';
import { createProviderKeyButton } from '../../../provider-requests.js';
import { button, create, dropdown, icon } from './dom.js';
import { getSavedValues } from './fields.js';
import { formatValue, summarizeValues } from './format.js';
import { getPresentation } from './library.js';
import { renderStackActions } from './stack.js';

/** Profiles that do not write text themselves: decision models, and adaptive profiles that choose who writes. */

/**
 * @param {Record<string, any>} route Adaptive profile
 * @param {Record<string, any>[]} profiles All profiles
 * @returns {boolean} Whether it chooses settings for a stack instead of who writes
 */
export function choosesPartials(route, profiles) {
    const found = profiles.filter(profile => route.candidates?.some(candidate => candidate?.profileId === profile.id));
    return found.length > 0 && found.every(profile => getPresentation(profile) === 'partial');
}

/** @returns {Record<string, string>} Names of the places an adaptive profile can be used in */
export const getScopeNames = () => ({
    [ROUTE_SCOPES.GLOBAL]: t`All chats`,
    [ROUTE_SCOPES.CHARACTER]: t`This character`,
    [ROUTE_SCOPES.GROUP]: t`This group`,
    [ROUTE_SCOPES.CHAT]: t`This chat`,
});

/**
 * @param {string} reason Reason why a connection cannot be used
 * @returns {string} Text for people
 */
function describeReason(reason) {
    switch (reason) {
        case 'missing': return t`This profile does not exist anymore.`;
        case 'kind': return t`This profile cannot write text.`;
        case 'unsupported': return t`This connection cannot be used without selecting it.`;
        case 'twice': return t`It is in the list twice.`;
        case 'description_missing': return t`It needs a description, so that the decision model knows when to choose it.`;
        default: return reason;
    }
}

/**
 * @param {string} label Name
 * @param {(Node|string|false|undefined|null)[]} content Value
 * @returns {HTMLElement} Row
 */
function renderRow(label, content) {
    return create('div', { class: 'cpm-value' }, [create('dt', {}, [create('span', { text: label })]), create('dd', {}, content)]);
}

/**
 * @param {Record<string, any>} profile Viewed profile
 * @param {Record<string, any>[]} profiles All profiles
 * @returns {Node[]} What has to be repaired before the profile can be used
 */
export function renderProblems(profile, profiles) {
    const messages = [
        !isDecisionModelsEnabled() && t`The extension "Decision Models" is switched off, so this profile has no effect.`,
        ...validateProfile(normalizeProfile(profile), profiles).map(({ message }) => translate(message)),
    ].filter(Boolean);
    return messages.map(text => create('p', { class: 'cpm-problem', role: 'note' }, [icon('fa-triangle-exclamation'), create('span', { text })]));
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Viewed decision profile
 * @returns {Node[]} Content of the tab
 */
export function renderDecision(manager, profile) {
    const problems = renderProblems(profile, manager.operations.list());
    const limits = Object.entries(profile.limits ?? {}).map(([key, value]) => `${getLimitLabel(key)}: ${value}`);
    return [
        ...problems,
        create('dl', { class: 'cpm-values' }, [
            renderRow(t`Address`, [create('span', { class: 'cpm-value-text', text: profile.url })]),
            renderRow(t`Model`, [create('span', { class: 'cpm-value-text', text: profile.model })]),
            renderRow(t`Secret`, [create('span', { class: 'cpm-value-text', text: profile['secret-id'] ? formatValue('secret-id', profile['secret-id']) : t`The key that is active` })]),
            limits.length > 0 && renderRow(t`Limits`, [create('span', { class: 'cpm-value-text', text: limits.join(' · ') })]),
        ]),
        !problems.length && createProviderKeyButton(profile.url),
        create('p', { class: 'cpm-hint', text: t`Features that use decisions send recent messages and their questions to this address. It answers questions and never writes a reply. Nothing is sent until you switch such a feature on.` }),
    ].filter(Boolean);
}

/**
 * @param {string} key Name of a limit
 * @returns {string} Label
 */
export function getLimitLabel(key) {
    return { requestTokens: t`Tokens per request`, questionTokens: t`Tokens per question`, questions: t`Questions per request`, concurrent: t`Requests at the same time` }[key] ?? key;
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} saved Viewed adaptive profile
 * @returns {Node[]} Content of the tab
 */
export function renderRoute(manager, saved) {
    const { operations } = manager;
    const route = normalizeProfile(saved);
    const profiles = operations.list();
    const getName = (id) => profiles.find(x => x.id === id)?.name ?? t`Missing profile`;
    const isForStack = choosesPartials(route, profiles);
    const test = manager.routeTest?.routeId === route.id ? manager.routeTest : null;

    return [
        ...renderProblems(saved, profiles),
        ...(isForStack ? renderUseInStack(manager, saved) : renderActivation(manager, route)),

        create('h4', { class: 'cpm-section-title', text: t`Who decides` }),
        create('dl', { class: 'cpm-values' }, [
            renderRow(t`Decision profile`, [create('span', { class: 'cpm-value-text', text: route.decisionProfileId ? getName(route.decisionProfileId) : t`Default decision profile` })]),
            renderRow(t`Instruction`, [create('span', { class: 'cpm-value-text', text: route.routingInstruction || (isForStack ? DEFAULT_STACK_INSTRUCTION : DEFAULT_SELECTION_INSTRUCTION) })]),
            renderRow(t`Without a decision`, [create('span', { class: 'cpm-value-text', text: route.fallbackProfileId ? getName(route.fallbackProfileId) : isForStack ? t`None of them` : t`No reply is written` })]),
        ]),

        create('div', { class: 'cpm-section-head' }, [
            create('h4', { class: 'cpm-section-title', text: isForStack ? t`Partial profiles` : t`Who can write` }),
            !isForStack && button({ key: 'check-route', icon: 'fa-list-check', text: t`Check connections`, title: t`See which of them can write now. Sends nothing.`, class: 'cpm-link-button', disabled: manager.busy, onClick: () => manager.testRoute(route.id) }),
        ]),
        create('div', { class: 'cpm-card' }, route.candidates.map(candidate => {
            const profile = profiles.find(x => x.id === candidate.profileId);
            const { text, source } = resolveProfileDescription(profile, { route: candidate.description });
            const result = test?.candidates.find(x => x.profileId === candidate.profileId);
            return create('div', { class: 'cpm-entry' }, [
                icon(isForStack ? 'fa-puzzle-piece' : 'fa-feather', 'cpm-entry-icon'),
                create('div', { class: 'cpm-row-text' }, [
                    create('span', { class: 'cpm-row-name', text: getName(candidate.profileId) }),
                    create('small', { text: text || t`No description` }),
                    isForStack && profile && create('small', { class: 'cpm-quiet', text: summarizeValues(getSavedValues(profile)) }),
                    source === 'route' && create('small', { class: 'cpm-quiet', text: t`This description is only for this adaptive profile.` }),
                    result && !result.eligible && create('small', { class: 'cpm-entry-missing', text: describeReason(result.reason) }),
                ]),
                result && create('span', { class: `cpm-entry-status ${result.eligible ? '' : 'cpm-entry-missing'}`, text: result.eligible ? t`Can write` : t`Cannot write` }),
                profile && button({ key: `open:${profile.id}`, icon: 'fa-arrow-up-right-from-square', title: t`Open "${profile.name}"`, class: 'cpm-small', onClick: () => manager.view(profile.id) }),
            ]);
        })),

        route.classes.length > 0 && create('h4', { class: 'cpm-section-title', text: t`Classes` }),
        route.classes.length > 0 && create('p', { class: 'cpm-hint', text: t`The decision model picks a class. The first profile in it that can be used is taken.` }),
        route.classes.length > 0 && create('div', { class: 'cpm-card' }, route.classes.map(routeClass => create('div', { class: 'cpm-entry' }, [
            icon('fa-tag', 'cpm-entry-icon'),
            create('div', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: routeClass.name }),
                create('small', { text: routeClass.description }),
                create('small', { text: routeClass.profileIds.map(getName).join(' › ') }),
            ]),
        ]))),

        test?.needsRequest && create('div', { class: 'cpm-section-head' }, [
            create('p', { class: 'cpm-hint', text: describeSelection(test, getName) }),
            button({ key: 'ask-route', icon: 'fa-vial', text: t`Ask the decision model`, class: 'cpm-link-button', disabled: manager.busy, onClick: () => manager.testRoute(route.id, true) }),
        ]),
    ].filter(Boolean);
}

/**
 * @param {import('../../decision-models/routing.js').RouteTest} test Result of a test
 * @param {(id: string) => string} getName Finds the name of a profile
 * @returns {string} What the decision model chose
 */
function describeSelection(test, getName) {
    if (!test.asked) return t`More than one can write, so a reply needs a decision.`;
    if (test.selection?.status === 'selected') return t`It would choose "${getName(test.selection.profileId)}" for the next reply.`;
    return t`It gave no usable answer. ${test.selection?.decision?.error?.message ?? ''}`;
}

/**
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} profile Adaptive profile that chooses between partial profiles
 * @returns {Node[]} How to use it
 */
function renderUseInStack(manager, profile) {
    const actions = renderStackActions(manager, profile);
    return [
        create('p', { class: 'cpm-hint', text: t`It works on top of another profile, and changes only the settings of the partial profile that is chosen.` }),
        actions.length > 0 && create('div', { class: 'cpm-hero-actions' }, actions),
    ].filter(Boolean);
}

/**
 * Where the adaptive profile is used, and the controls to change that.
 * @param {import('./manager.js').ConnectionProfileManager} manager The manager
 * @param {Record<string, any>} route Adaptive profile
 * @returns {Node[]} Row with controls
 */
function renderActivation(manager, route) {
    const { routing } = manager.operations;
    const names = getScopeNames();
    const scopes = routing.getScopes();
    const active = routing.getActive();
    if (active?.profileId === route.id) {
        return [create('div', { class: 'cpm-route-use' }, [
            create('span', { class: 'cpm-chip cpm-chip-good', text: t`In use: ${names[active.scope]}` }),
            button({ key: 'stop-route', icon: 'fa-stop', text: t`Stop using it`, disabled: manager.busy, onClick: () => manager.run(async () => routing.set('', active.scope)) }),
            active.scope !== ROUTE_SCOPES.CHAT && scopes.includes(ROUTE_SCOPES.CHAT) && button({ key: 'route-off', icon: 'fa-ban', text: t`Not in this chat`, disabled: manager.busy, onClick: () => manager.run(async () => routing.set(ROUTE_OFF, ROUTE_SCOPES.CHAT)) }),
        ])];
    }
    if (!scopes.includes(manager.routeScope)) manager.routeScope = ROUTE_SCOPES.GLOBAL;
    const use = async () => {
        routing.set(route.id, manager.routeScope);
        if (routing.getActive()?.profileId !== route.id) toastr.info(t`It is saved, but this chat has its own choice. Choose it for this chat too, if it should be used here.`, route.name);
    };
    const scope = dropdown({
        key: 'route-scope', label: t`Where to use it`, value: manager.routeScope,
        choices: scopes.map(value => ({ value, label: names[value] })),
        onChange: (value) => { manager.routeScope = value; },
    });
    return [create('div', { class: 'cpm-route-use' }, [
        scope,
        button({ key: 'use-route', icon: 'fa-check', text: t`Let it choose the writer`, class: 'menu_button_default', disabled: manager.busy, onClick: () => manager.run(use) }),
    ]), active && create('p', { class: 'cpm-hint', text: t`Another adaptive profile is in use here: ${manager.operations.list().find(x => x.id === active.profileId)?.name ?? t`Missing profile`} (${names[active.scope]})` })];
}

/**
 * Tells the user what a live test sends, and where.
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 * @param {Record<string, any>} profile Adaptive profile
 * @returns {Promise<boolean>} Whether the user agrees
 */
export async function confirmLiveTest(operations, profile) {
    const { state, options, instruction } = await operations.routing.test({ routeId: profile.id });
    const deciderId = normalizeProfile(profile).decisionProfileId || getDecisionSettings().profileId;
    const decider = operations.list().find(x => x.id === deciderId);
    if (!decider) throw new Error(t`No decision profile is chosen. Set a default one, or choose one in this adaptive profile.`);
    const content = create('div', { class: 'cpm-dialog' }, [
        create('p', { text: t`This is sent to "${decider.name}" (${decider.url || decider.model || decider.api || ''}) now. It can cost money. No reply is written, and nothing is changed.` }),
        create('pre', { class: 'cpm-preview', text: JSON.stringify({ state, instruction, options: options.map(({ label, description }) => ({ label, description })) }, null, 4) }),
    ]);
    content.prepend(create('h3', { text: t`Ask the decision model?` }));
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', { okButton: t`Send`, cancelButton: t`Cancel`, leftAlign: true, allowVerticalScrolling: true }).show();
    return result === POPUP_RESULT.AFFIRMATIVE;
}
