import { DEFAULT_STACK_INSTRUCTION, getProfileMode, PROFILE_SETTINGS } from '../../../connection-profiles/composition.js';
import { DECISION_PROTOCOLS, getProfileDescription, normalizeProfile, PROFILE_KINDS, validateProfile } from '../../../connection-profiles/model.js';
import { DEFAULT_SELECTION_INSTRUCTION } from '../../decision-models/candidates.js';
import { DECISION_SERVICES } from '../../decision-models/connection.js';
import { t, translate } from '../../../i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../popup.js';
import { uuidv4 } from '../../../utils.js';
import { button, create, dropdown, redraw } from './dom.js';
import { getFieldEffect, getSavedValues, isSameValue, SETUP_FIELDS } from './fields.js';
import { formatValue, getFieldLabel } from './format.js';
import { getPresentation, getSubtitle } from './library.js';
import { getLoadedSetup, getManualChanges } from './live.js';
import { choosesPartials, getLimitLabel } from './special.js';

/** Forms for what the Connection Profiles drawer cannot edit. They return what to save, and save nothing themselves. */

/**
 * Creates a text field that writes into an object while typing.
 * @param {object} options Options
 * @param {string} options.key Identifies the field
 * @param {string} options.label Visible label
 * @param {Record<string, any>} options.target Object to change
 * @param {string} options.property Property to change
 * @param {string} [options.placeholder] Placeholder
 * @param {number} [options.rows] Lines. More than one creates a larger field.
 * @param {string} [options.type] Input type for a single line
 * @returns {HTMLElement} Label with the field
 */
function textField({ key, label, target, property, placeholder, rows = 1, type = 'text' }) {
    const props = { class: 'text_pole', 'data-key': key, placeholder, on: { input: () => { target[property] = field.value; } } };
    const field = rows > 1 ? create('textarea', { ...props, rows }) : create('input', { ...props, type });
    field.value = target[property] ?? '';
    return create('label', { class: 'cpm-field' }, [create('span', { text: label }), field]);
}

/**
 * Shows a form until its content is valid or the user cancels, so nothing that was typed is lost.
 * @param {HTMLElement} content Form
 * @template {Record<string, any>} T
 * @param {() => T} read Gets what to save from the form
 * @param {(value: T) => {message: string}[]} validate Finds out what is wrong with it
 * @returns {Promise<T|null>} Valid value, or null
 */
async function showForm(content, read, validate) {
    const problems = create('div', { class: 'cpm-problems', role: 'alert' });
    content.append(problems);
    content.querySelector('[data-key="name"]').setAttribute('autofocus', '');
    const popup = new Popup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        wide: true,
        leftAlign: true,
        allowVerticalScrolling: true,
        onClosing: (closing) => {
            if (closing.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const issues = validate(read());
            problems.replaceChildren(...issues.map(({ message }) => create('p', { class: 'cpm-problem', text: translate(message) })));
            problems.scrollIntoView({ block: 'nearest' });
            return !issues.length;
        },
    });
    return await popup.show() === POPUP_RESULT.AFFIRMATIVE ? read() : null;
}

/**
 * @param {Record<string, any>[]} profiles All profiles
 * @param {Record<string, any>} [profile] Existing decision profile
 * @returns {Promise<Record<string, any>|null>} Profile to save, or null if it was canceled
 */
export async function editDecision(profiles, profile) {
    const draft = structuredClone(profile ?? { kind: PROFILE_KINDS.DECISION, name: '', url: '', model: '' });
    const limits = Object.fromEntries(Object.entries(draft.limits ?? {}).map(([key, value]) => [key, String(value)]));
    const read = () => normalizeProfile({
        ...draft,
        limits: Object.fromEntries(Object.entries(limits).filter(([, value]) => value !== '').map(([key, value]) => [key, Number(value)])),
    });

    const protocols = {
        [DECISION_PROTOCOLS.SYSTEM_ONE]: { label: t`System One, such as Jev`, url: 'https://example.com/v1/systemone' },
        [DECISION_PROTOCOLS.OPENAI]: { label: t`OpenAI Decisions`, url: t`Empty: ${DECISION_SERVICES.openai.url}`, model: 'gpt-6-luna' },
    };
    const protocol = draft.protocol || DECISION_PROTOCOLS.SYSTEM_ONE;
    const url = textField({ key: 'url', label: t`Address`, target: draft, property: 'url', type: 'url' });
    const model = textField({ key: 'model', label: t`Model`, target: draft, property: 'model' });
    const setProtocol = (id) => {
        draft.protocol = id;
        url.querySelector('input').placeholder = protocols[id]?.url ?? '';
        model.querySelector('input').placeholder = protocols[id]?.model ?? '';
    };
    setProtocol(protocol);

    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: profile ? t`Edit decision model` : t`New decision model` }),
        create('p', { class: 'cpm-hint', text: t`A decision model answers questions, such as which connection fits the next reply. It never writes one.` }),
        textField({ key: 'name', label: t`Name`, target: draft, property: 'name' }),
        create('label', { class: 'cpm-field' }, [create('span', { text: t`Type` }), dropdown({
            key: 'protocol', value: protocol,
            // A type of a newer version stays as it is
            choices: [...new Set([...Object.keys(protocols), protocol])].map(id => ({ value: id, label: protocols[id]?.label ?? id })),
            onChange: setProtocol,
        })]),
        url,
        model,
        create('details', { open: Object.keys(limits).length > 0 }, [
            create('summary', { text: t`Limits of this server` }),
            create('p', { class: 'cpm-hint', text: t`Leave a field empty to use the usual limit.` }),
            create('div', { class: 'cpm-field-grid' }, ['requestTokens', 'questionTokens', 'questions', 'concurrent']
                .map(key => textField({ key: `limit:${key}`, label: getLimitLabel(key), target: limits, property: key, type: 'number' }))),
        ]),
    ]);
    return showForm(content, read, value => validateProfile(value, profiles));
}

/** The parts of a connection that can be changed without the rest of it */
const FREE_CONNECTION_KEYS = ['model', 'prompt-post-processing'];

/**
 * Asks which settings a partial profile has. A new one starts with what was changed in the live setup.
 * @param {Pick<import('./manager.js').ConnectionProfileManager, 'operations'|'live'|'getSelected'>} manager The manager
 * @param {Record<string, any>} [profile] Existing partial profile
 * @returns {Promise<import('./operations.js').PartialDraft|null>} Profile to save, or null if it was canceled
 */
export async function editPartial({ operations, live, getSelected }, profile) {
    const profiles = operations.list();
    const selected = getSelected();
    const saved = profile ? getSavedValues(profile) : {};
    const changed = profile ? {} : Object.fromEntries(getManualChanges(getLoadedSetup(operations), live).map(change => [change.key, change.live]));
    const mode = profile ? getProfileMode(profile) : live.mode;
    const isOffered = ({ key, group }) => live.mode === mode && (group !== 'connection' || FREE_CONNECTION_KEYS.includes(key)) && getFieldEffect(live.values, key) !== 'keep';
    const available = SETUP_FIELDS.filter(field => Object.hasOwn(saved, field.key) || isOffered(field)).map(({ key }) => key);
    const values = Object.fromEntries(available.map(key => [key, saved[key] ?? live.values[key]]));
    const listed = new Set(available.filter(key => Object.hasOwn(saved, key) || Object.hasOwn(changed, key)));
    // What is listed first stays there when it is turned off
    const first = available.filter(key => listed.has(key));
    const draft = { name: profile?.name ?? '', description: profile?.description ?? '', onlyFor: profile?.onlyFor ?? [], isStacked: !profile };
    // Settings of a newer version are kept
    const unknown = Object.entries(profile?.values ?? {}).filter(([key]) => !Object.hasOwn(PROFILE_SETTINGS, key));
    const read = () => ({
        ...(profile ? { id: profile.id } : {}),
        name: draft.name.trim(),
        description: draft.description.trim(),
        values: Object.fromEntries([...available.filter(key => listed.has(key)).map(key => [key, values[key]]), ...unknown]),
        mode,
        onlyFor: draft.onlyFor,
        ...(draft.isStacked && operations.stack && selected ? { stackOn: selected.id } : {}),
    });

    const scopes = [[], draft.onlyFor, selected && selected.id !== profile?.id ? [selected.id] : []];
    const scopeChoices = [...new Map(scopes.map(ids => [ids.join(), {
        value: ids.join(), ids, label: ids.length ? t`Only for ${ids.map(id => profiles.find(x => x.id === id)?.name ?? t`Missing profile`).join(', ')}` : t`For all profiles`,
    }])).values()];
    const stacked = create('input', { type: 'checkbox', 'data-key': 'stacked', on: { change: () => { draft.isStacked = stacked.checked; } } });
    stacked.checked = draft.isStacked;

    const body = create('div', { class: 'cpm-dialog' });
    const drawValue = (key) => {
        const box = create('input', { type: 'checkbox', name: 'setting', value: key, 'data-key': `setting:${key}`, on: { change: () => {
            if (box.checked) listed.add(key);
            else listed.delete(key);
        } } });
        box.checked = listed.has(key);
        const canUseCurrent = live.mode === mode && getFieldEffect(live.values, key) !== 'keep' && !isSameValue(key, values[key], live.values[key]);
        return create('div', { class: 'cpm-setting' }, [
            create('label', { class: 'checkbox_label' }, [box, create('span', {}, [create('strong', { text: getFieldLabel(key) }), ' ', create('span', { text: formatValue(key, values[key]) })])]),
            canUseCurrent && button({ key: `current:${key}`, text: t`Use current: ${formatValue(key, live.values[key])}`, class: 'cpm-small', onClick: () => {
                values[key] = live.values[key];
                listed.add(key);
                draw();
            } }),
        ]);
    };
    const more = available.filter(key => !first.includes(key));
    const moreList = create('div', { class: 'cpm-card cpm-choices' });
    const details = more.length > 0 && create('details', { open: !first.length }, [create('summary', { text: t`More settings: ${more.length}` }), moreList]);
    const draw = () => {
        moreList.replaceChildren(...more.map(drawValue));
        redraw(body, [
            create('h3', { text: profile ? t`Edit partial profile` : t`Save as partial profile` }),
            create('p', { class: 'cpm-hint', text: t`It has only the settings you choose here. On top of another profile, it changes these and nothing else.` }),
            textField({ key: 'name', label: t`Name`, target: draft, property: 'name', placeholder: t`Example: Calm` }),
            first.length > 0 && create('div', { class: 'cpm-card cpm-choices' }, first.map(drawValue)),
            details,
            textField({ key: 'description', label: t`When to use it`, target: draft, property: 'description', placeholder: t`Example: Slow, quiet scenes`, rows: 2 }),
            scopeChoices.length > 1 && create('label', { class: 'cpm-field' }, [create('span', { text: t`Offer it` }), dropdown({
                key: 'only-for', value: draft.onlyFor.join(), choices: scopeChoices,
                onChange: (value) => { draft.onlyFor = scopeChoices.find(choice => choice.value === value).ids; },
            })]),
            !profile && operations.stack && selected && create('label', { class: 'checkbox_label' }, [stacked, create('span', { text: t`Put it on top of "${selected.name}"` })]),
        ]);
    };

    draw();
    return showForm(create('div', {}, [body]), read, value => [
        ...validateProfile({ id: value.id, name: value.name }, profiles),
        ...(Object.keys(value.values).length ? [] : [{ message: 'Choose at least one setting.' }]),
    ]);
}

/**
 * @param {Record<string, any>[]} profiles All profiles
 * @param {{id: string, name: string}[]} deciders Profiles that can answer decisions
 * @param {Record<string, any>} [profile] Existing adaptive profile
 * @param {object} [options] Options
 * @param {boolean} [options.canStack] Whether profiles can be put on top of others
 * @returns {Promise<Record<string, any>|null>} Profile to save, or null if it was canceled
 */
export async function editRoute(profiles, deciders, profile, { canStack = false } = {}) {
    const draft = normalizeProfile(profile ?? { kind: PROFILE_KINDS.ADAPTIVE, name: '' });
    const used = new Set(draft.candidates.map(candidate => candidate.profileId));
    let isForStack = choosesPartials(draft, profiles);
    // Only Chat Completion connections can write without being selected. Others stay visible if they are already used.
    const fits = (x) => Boolean(x) && (isForStack ? getPresentation(x) === 'partial' : getPresentation(x) === 'completion' && getProfileMode(x) === 'cc');
    const all = [...draft.candidates, ...[...profiles].sort((a, b) => a.name.localeCompare(b.name)).filter(x => !used.has(x.id)).map(x => ({ profileId: x.id, description: '' }))];
    let listed = new Set(used);
    let candidates = [];
    const findCandidates = () => { candidates = all.filter(({ profileId }) => listed.has(profileId) || fits(profiles.find(x => x.id === profileId))); };
    findCandidates();
    const getName = (id) => profiles.find(x => x.id === id)?.name ?? t`Missing profile`;
    // A saved reference that is not available anymore stays selected until the user changes it
    const withMissing = (choices, id) => choices.some(choice => choice.value === id) ? choices : [...choices, { value: id, label: getName(id) }];
    const read = () => normalizeProfile({ ...draft, candidates: candidates.filter(candidate => listed.has(candidate.profileId)) });

    const body = create('div', { class: 'cpm-dialog' });
    const draw = () => redraw(body, [
        create('h3', { text: profile ? t`Edit adaptive profile` : t`New adaptive profile` }),
        create('p', { class: 'cpm-hint', text: isForStack
            ? t`A decision model picks one of these partial profiles for each reply. Put the adaptive profile on top of another one to use it.`
            : t`A decision model picks one of these connections for each reply. The selected connection stays selected.` }),
        textField({ key: 'name', label: t`Name`, target: draft, property: 'name', placeholder: isForStack ? t`Example: Mood` : '' }),
        (canStack || isForStack) && create('label', { class: 'cpm-field' }, [create('span', { text: t`It chooses` }), dropdown({
            key: 'purpose', value: isForStack ? 'stack' : 'writer',
            choices: [{ value: 'writer', label: t`Who writes the reply` }, { value: 'stack', label: t`Which settings go on top` }],
            onChange: (value) => {
                isForStack = value === 'stack';
                listed = new Set([...used].filter(id => fits(profiles.find(x => x.id === id))));
                draft.fallbackProfileId = listed.has(draft.fallbackProfileId) ? draft.fallbackProfileId : '';
                draft.classes.forEach(routeClass => { routeClass.profileIds = routeClass.profileIds.filter(id => listed.has(id)); });
                findCandidates();
                draw();
            },
        })]),
        create('label', { class: 'cpm-field' }, [create('span', { text: t`Decision profile` }), dropdown({
            key: 'decider', value: draft.decisionProfileId,
            choices: withMissing([{ value: '', label: t`Default decision profile` }, ...deciders.map(x => ({ value: x.id, label: x.name }))], draft.decisionProfileId),
            onChange: (id) => { draft.decisionProfileId = id; },
        })]),
        textField({ key: 'instruction', label: t`Instruction`, target: draft, property: 'routingInstruction', placeholder: isForStack ? DEFAULT_STACK_INSTRUCTION : DEFAULT_SELECTION_INSTRUCTION, rows: 2 }),

        create('h4', { class: 'cpm-section-title', text: isForStack ? t`Partial profiles` : t`Who can write` }),
        candidates.length
            ? create('div', { class: 'cpm-card' }, candidates.map(candidate => drawCandidate(candidate)))
            : create('p', { class: 'cpm-empty', text: isForStack ? t`There is no partial profile yet. Save one first.` : t`There is no Chat Completion profile yet. Save one first.` }),

        create('div', { class: 'cpm-section-head' }, [
            create('h4', { class: 'cpm-section-title', text: t`Classes` }),
            button({ key: 'add-class', icon: 'fa-plus', text: t`Add class`, class: 'cpm-link-button', onClick: () => {
                draft.classes.push({ id: uuidv4(), name: '', description: '', profileIds: [] });
                draw();
            } }),
        ]),
        create('p', { class: 'cpm-hint', text: t`Optional. With classes, the decision model picks a class instead of a profile, and the first profile in it that can be used is taken.` }),
        ...draft.classes.map((routeClass, index) => drawClass(routeClass, index)),

        create('label', { class: 'cpm-field' }, [create('span', { text: t`Without a decision` }), dropdown({
            key: 'fallback', value: draft.fallbackProfileId,
            choices: withMissing([{ value: '', label: isForStack ? t`None of them` : t`Stop and show the problem` }, ...candidates.filter(x => !isForStack || listed.has(x.profileId)).map(x => ({ value: x.profileId, label: t`Use ${getName(x.profileId)}` }))], draft.fallbackProfileId),
            onChange: (id) => { draft.fallbackProfileId = id; },
        })]),
    ]);

    /**
     * @param {{profileId: string, description: string}} candidate Connection that could write
     * @returns {HTMLElement} Row
     */
    function drawCandidate(candidate) {
        const { profileId } = candidate;
        const saved = profiles.find(x => x.id === profileId);
        const isUsed = listed.has(profileId);
        const box = create('input', { type: 'checkbox', 'data-key': `candidate:${profileId}`, on: { change: () => {
            if (box.checked) {
                listed.add(profileId);
            } else {
                listed.delete(profileId);
                draft.classes.forEach(routeClass => { routeClass.profileIds = routeClass.profileIds.filter(id => id !== profileId); });
                if (isForStack && draft.fallbackProfileId === profileId) draft.fallbackProfileId = '';
            }
            draw();
        } } });
        box.checked = isUsed;
        return create('div', { class: 'cpm-choice' }, [
            create('label', { class: 'checkbox_label' }, [box, create('span', {}, [create('strong', { text: getName(profileId) }), ' ', create('small', { text: saved ? getSubtitle(saved) : '' })])]),
            isUsed && textField({
                key: `when:${profileId}`, label: t`When to use it here`, target: candidate, property: 'description', rows: 2,
                placeholder: getProfileDescription(saved) || (isForStack ? t`Example: Slow, quiet scenes` : t`Example: Long scenes with several characters`),
            }),
        ]);
    }

    /**
     * @param {{name: string, description: string, profileIds: string[]}} routeClass Class
     * @param {number} index Position
     * @returns {HTMLElement} Form part
     */
    function drawClass(routeClass, index) {
        const free = [...listed].filter(id => !routeClass.profileIds.includes(id));
        return create('fieldset', { class: 'cpm-card cpm-class' }, [
            create('legend', { text: t`Class ${index + 1}` }),
            textField({ key: `class-name:${index}`, label: t`Name`, target: routeClass, property: 'name' }),
            textField({ key: `class-when:${index}`, label: t`When to use it`, target: routeClass, property: 'description', rows: 2 }),
            create('ol', { class: 'cpm-members' }, routeClass.profileIds.map((id, position) => create('li', {}, [
                create('span', { text: getName(id) }),
                position > 0 && button({ key: `class-up:${index}:${id}`, icon: 'fa-arrow-up', title: t`Try "${getName(id)}" earlier`, class: 'cpm-small', onClick: () => {
                    routeClass.profileIds.splice(position - 1, 2, id, routeClass.profileIds[position - 1]);
                    draw();
                } }),
                button({ key: `class-out:${index}:${id}`, icon: 'fa-xmark', title: t`Remove "${getName(id)}" from this class`, class: 'cpm-small', onClick: () => {
                    routeClass.profileIds.splice(position, 1);
                    draw();
                } }),
            ]))),
            create('div', { class: 'cpm-section-head' }, [
                free.length > 0 && dropdown({
                    key: `class-add:${index}`, label: t`Add a profile to this class`, value: '',
                    choices: [{ value: '', label: t`Add a profile…` }, ...free.map(id => ({ value: id, label: getName(id) }))],
                    onChange: (id) => {
                        routeClass.profileIds.push(id);
                        draw();
                    },
                }),
                button({ key: `class-delete:${index}`, icon: 'fa-trash-can', text: t`Remove class`, onClick: () => {
                    draft.classes.splice(index, 1);
                    draw();
                } }),
            ]),
        ]);
    }

    draw();
    return showForm(create('div', {}, [body]), read, value => validateProfile(value, profiles));
}

/**
 * @param {Record<string, any>} profile Profile
 * @returns {Promise<string|null>} New description, or null if it was canceled
 */
export async function editDescription(profile) {
    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: t`When to use "${profile.name}"` }),
        create('p', { text: t`For you, and for decision models that choose between profiles.` }),
    ]);
    const result = await new Popup(content, POPUP_TYPE.INPUT, profile.description ?? '', { okButton: t`Save`, rows: 3, leftAlign: true }).show();
    return typeof result === 'string' ? result : null;
}

/**
 * Lets the user choose which profiles go into a file.
 * @param {Record<string, any>[]} profiles All profiles
 * @param {string|null} viewedId Profile that is shown
 * @returns {Promise<string[]|null>} Ids, or null if it was canceled
 */
export async function chooseExport(profiles, viewedId) {
    const boxes = profiles.map(profile => {
        const box = create('input', { type: 'checkbox', on: { change: () => update() } });
        box.checked = profile.id === viewedId;
        return { profile, box };
    });
    const getChosen = () => boxes.filter(({ box }) => box.checked).map(({ profile }) => profile);
    const missing = create('p', { class: 'cpm-problem', role: 'status' });
    const update = () => {
        const chosen = getChosen();
        const needed = new Set(chosen.flatMap(getReferences));
        const names = profiles.filter(profile => needed.has(profile.id) && !chosen.includes(profile)).map(profile => profile.name);
        missing.hidden = !names.length;
        missing.textContent = t`Also needed, but not chosen: ${names.join(', ')}`;
    };
    const setAll = (checked) => {
        boxes.forEach(({ box }) => { box.checked = checked; });
        update();
    };
    update();

    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: t`Export profiles` }),
        create('p', { text: t`The file contains no keys and no request headers. It does contain addresses, models and names.` }),
        create('div', { class: 'cpm-section-head' }, [
            button({ key: 'all', text: t`Choose all`, class: 'cpm-link-button', onClick: () => setAll(true) }),
            button({ key: 'none', text: t`Choose none`, class: 'cpm-link-button', onClick: () => setAll(false) }),
        ]),
        create('div', { class: 'cpm-card cpm-choices' }, boxes.map(({ profile, box }) => create('label', { class: 'checkbox_label' }, [box, create('span', { text: profile.name })]))),
        missing,
    ]);
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Export`, cancelButton: t`Cancel`, leftAlign: true, allowVerticalScrolling: true,
        onClosing: (closing) => {
            if (closing.result !== POPUP_RESULT.AFFIRMATIVE || getChosen().length) return true;
            toastr.warning(t`Choose at least one profile.`);
            return false;
        },
    }).show();
    return result === POPUP_RESULT.AFFIRMATIVE ? getChosen().map(profile => profile.id) : null;
}

/**
 * @param {Record<string, any>} profile Profile
 * @returns {string[]} Ids of the profiles it needs
 */
function getReferences(profile) {
    const list = (value) => Array.isArray(value) ? value.map(entry => entry?.profileId) : [];
    return [...list(profile.stack), ...list(profile.candidates), profile.connectionProfileId, profile.decisionProfileId, profile.fallbackProfileId].filter(Boolean);
}

/**
 * Asks before something that changes other profiles or settings too.
 * @param {object} options Options
 * @param {string} options.title Question
 * @param {string} options.text What happens
 * @param {import('./dependents.js').Dependent[]} options.dependents What is affected
 * @param {string} options.okButton Text of the button that goes on
 * @returns {Promise<boolean>} Whether to go on
 */
export async function confirmImpact({ title, text, dependents, okButton }) {
    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: title }),
        create('p', { text }),
        dependents.length > 0 && create('ul', { class: 'cpm-usage' }, dependents.map(({ name, role }) => create('li', {}, [
            create('span', {}, [create('strong', { text: name }), role && create('small', { text: ` ${role}` })]),
        ]))),
    ]);
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', { okButton, cancelButton: t`Cancel`, leftAlign: true, allowVerticalScrolling: true }).show();
    return result === POPUP_RESULT.AFFIRMATIVE;
}
