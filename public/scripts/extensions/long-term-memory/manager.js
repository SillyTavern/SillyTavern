import { moment } from '../../../lib.js';
import { characters, getCurrentChatId, openCharacterChat, selectCharacterById } from '../../../script.js';
import { renderExtensionTemplateAsync } from '../../extensions.js';
import { groups, openGroupById, openGroupChat } from '../../group-chats.js';
import { t } from '../../i18n.js';
import { Popup, POPUP_TYPE } from '../../popup.js';
import { power_user } from '../../power-user.js';
import { executeSlashCommandsWithOptions } from '../../slash-commands.js';
import { getTokenCountAsync } from '../../tokenizers.js';
import { debounce, timestampToMoment } from '../../utils.js';
import { debounce_timeout } from '../../constants.js';
import { add, attempt, cancelLearning, describeUsage, edit, forget, getLastRecall, getOpenChat, getPersona, request, restore, SCOPES, setChat, setChatLearned, status } from './memories.js';

/** The window in which the user sees, corrects, pins and forgets memories. */

/**
 * @typedef {object} Entry One exchange, note or recalled memory
 * @property {object[]} sources Where it comes from
 * @property {string} state Whether it is learned already
 * @property {boolean} [isSummary] Whether Hindsight combined it from several memories
 * @property {{ id: string, text: string, isPinned: boolean, isEdited: boolean, isForgotten?: boolean }[]} facts What is remembered
 */

/** Entries that are shown at once. The server keeps the rest, because there can be many thousands. */
const PAGE_SIZE = 100;
/** After this time, the user is told that something is being loaded. */
const SLOW_TIME = 300;
const MAX_TEXT_LENGTH = 4000;
/** A summary with more sources shows them only on demand. */
const MAX_SOURCES = 3;
/** Place of the editor for something new */
const NEW = 'new';

/** The content of the window and what it shows. It stays after closing, for what is still being saved then */
let manager = null;
/** The view that was open the last time */
let lastView = 'known';

/**
 * @param {string} name Name of a part of the window
 * @returns {JQuery} The part
 */
const getPart = name => manager.content.find(`[data-part="${name}"]`);

// Names

/**
 * @param {{ avatar?: string, group?: string }} owner Whose memory it is
 * @returns {string} Name of the character or group
 */
function getOwnerName({ avatar, group }) {
    return group ? groups.find(x => String(x.id) === String(group))?.name ?? t`Deleted group`
        : characters.find(x => x.avatar === avatar)?.name ?? String(avatar ?? '').replace(/\.png$/, '');
}

/**
 * @param {string|null} persona Identity of a persona
 * @returns {string} Its name
 */
function getPersonaName(persona) {
    const [, type, value] = /^(avatar|name):(.*)$/s.exec(persona ?? '') ?? [];
    return (type === 'avatar' ? power_user.personas[value] : value) || t`Deleted persona`;
}

/**
 * @param {string} scope Who may know a note
 * @param {object} owner Character or group, and persona
 * @returns {string} Description with names
 */
function describeScope(scope, owner) {
    switch (scope) {
        case 'relationship': return t`${getOwnerName(owner)} with ${getPersonaName(owner.persona)}`;
        case 'character': return t`${getOwnerName(owner)} with every persona`;
        case 'persona': return t`Every character with ${getPersonaName(owner.persona)}`;
        case 'chat': return owner.file ? t`Only the chat ${owner.file}` : t`Only this chat`;
        default: return t`All characters and personas`;
    }
}

/**
 * @param {object} source Where a memory comes from
 * @returns {string} Description
 */
function describeSource(source) {
    const moment = timestampToMoment(source.date);
    const date = moment.isValid() ? moment.format('ll') : '';
    if (source.note) {
        return [t`Added manually`, describeScope(source.note, source), date].filter(Boolean).join(' · ');
    }
    const owner = manager.view === 'all' ? t`${getOwnerName(source)} with ${getPersonaName(source.persona)}` : '';
    const isObvious = source.isOpenChat && manager.view !== 'all';
    const chat = isObvious ? manager.view === 'chat' ? '' : t`This chat` : source.isDeleted ? t`${source.file} (deleted)` : source.file;
    return [owner, chat, t`Messages ${source.first}–${source.last}`, date].filter(Boolean).join(' · ');
}

// What is shown

/** @returns {object} What was used for the last reply, like an answer of the server */
function getUsed() {
    const { memories, problem } = getLastRecall();
    const words = getSearch().toLowerCase().split(/\s+/).filter(Boolean);
    const entries = memories
        .filter(({ sources, text, isPinned }) => {
            const all = `${text} ${sources.map(describeSource).join(' ')}`.toLowerCase();
            return (!manager.onlyPinned || isPinned) && words.every(x => all.includes(x));
        })
        .map(({ sources, isSummary, id, text, isPinned }) => ({ sources, isSummary, state: 'ready', facts: [{ id, text, isPinned, isEdited: false }] }));
    return { entries, problem, isComplete: true, hasMore: false, count: entries.length, empty: 0, owners: [], personas: [], pinned: memories.filter(x => x.isPinned).map(x => x.text) };
}

/** Loads what fits to the open view and to what the user is looking for, and shows it. */
async function load() {
    const { view, limit, owner, onlyPinned } = manager;
    const current = manager.loading = {};
    const search = getSearch();
    // Saved before, so that a change in the meantime is noticed.
    const signature = getSignature();
    const wasBusy = isBusy();
    const showResult = result => {
        if (manager.loading === current && isBusy() && !wasBusy) {
            // It would replace what the user has started since then. It is loaded again after that.
            manager.signature = '';
        } else if (manager.loading === current) {
            Object.assign(manager, result, { signature, isLoaded: true, entries: result.entries.map(({ source, ...entry }) => ({ ...entry, sources: entry.sources ?? [source] })) });
            show();
        }
    };
    if (view === 'used') {
        showResult(getUsed());
        return;
    }
    const options = { chat: getOpenChat(), persona: getPersona(), from: view, limit, owner, onlyPinned, search, ...(search ? { names: getNames(), locale: moment.locale() } : {}) };
    // With many memories, looking at all of them takes a moment the first time.
    const timer = setTimeout(() => manager.loading === current && manager.isLoaded && getPart('summary').text(t`Loading…`), SLOW_TIME);
    const knownOwners = manager.owners.join();
    try {
        const result = await request('list', { ...options, isQuick: true });
        showResult(result);
        if (search && manager.loading === current && manager.owners.join() !== knownOwners) {
            // Now their names are known too.
            await load();
            return;
        }
        if (!result.isComplete && manager.loading === current) {
            const { entries, ...numbers } = await request('list', options);
            if (!isBusy()) {
                showResult({ entries, ...numbers });
            } else if (manager.loading === current) {
                Object.assign(manager, numbers);
                showNumbers();
            }
        }
    } finally {
        clearTimeout(timer);
    }
}

/** @returns {string} What the user is looking for */
const getSearch = () => String(getPart('search').val()).trim();

/** @returns {Record<string, string>} What the user sees instead of the keys that the server has */
function getNames() {
    return Object.fromEntries([
        ...manager.owners.map(x => [x, getOwnerName(parseOwner(x))]),
        ...manager.personas.map(x => [`persona:${x}`, getPersonaName(x)]),
    ]);
}

/**
 * @param {string} key Key of a character or group
 * @returns {{ avatar?: string, group?: string }} The character or group
 */
function parseOwner(key) {
    const [, type, value] = /^(avatar|group):(.*)$/s.exec(key) ?? [];
    return { [type]: value };
}

/** @returns {string} Something that is different when the memories are */
const getSignature = () => JSON.stringify([status?.ready, status?.waiting, status?.deleting, status?.problem, status?.chat]);

/** Fills the list of characters. It is only needed if all memories are shown. */
function showOwners() {
    const { view, owners, owner } = manager;
    const options = owners.map(key => ({ key, name: getOwnerName(parseOwner(key)) })).sort((a, b) => a.name.localeCompare(b.name))
        .map(({ key, name }) => $('<option></option>').val(key).text(name));
    const select = getPart('owner').toggle(view === 'all' && owners.length > 1);
    // Filling it again would close it.
    if (!select.is(':focus')) {
        select.empty().append($('<option value=""></option>').text(t`All characters`), options).val(owner);
    }
}

/** @returns {boolean} Whether nothing may move, because someone is writing or may still want to undo something */
const isBusy = () => !!manager.editing || manager.entries.some(x => x.facts.some(fact => fact.isForgotten));

/** Shows everything around the list. */
function showNumbers() {
    showOwners();
    manager.content.find('[data-action="more"]').toggle(manager.hasMore);
    void showSummary();
}

/** Shows what is loaded. Keeps the focus where it was. */
function show() {
    const { view, problem, entries, isLoaded, onlyPinned, content, empty } = manager;
    content.find('[data-view]').each((_, button) => void $(button).toggleClass('toggleEnabled', button.dataset.view === view).attr('aria-pressed', String(button.dataset.view === view)));
    content.find('[data-action="only-pinned"]').toggleClass('toggleEnabled', onlyPinned).attr('aria-pressed', String(onlyPinned));

    const focused = /** @type {HTMLElement} */ (document.activeElement)?.closest('[data-part="list"] [data-action]');
    const { action, id } = /** @type {HTMLElement} */ (focused)?.dataset ?? {};

    getPart('list').empty().append(entries.map(createEntry));

    const list = getPart('list');
    if (problem) {
        list.prepend($('<div class="long_term_memory_note has_problem"></div>').text(t`Could not load learned memories: ${problem}`));
    } else if (!entries.length) {
        list.append($('<div class="long_term_memory_note"></div>').text(isLoaded ? getEmptyText() : t`Loading…`));
    }
    if (view === 'chat' && empty && entries.length && !getSearch() && !onlyPinned) {
        list.append($('<small></small>').text(t`Exchanges without memories: ${empty}`));
    }
    if (action) {
        focusAction(action, id);
    }
    showNumbers();
}

/** @returns {string} Why nothing is shown */
function getEmptyText() {
    if (getSearch() || manager.onlyPinned || manager.owner) {
        return t`No matching memories.`;
    }
    switch (manager.view) {
        case 'used': return t`No memories were used for the last reply.`;
        case 'chat': return t`No memories learned from this chat.`;
        case 'known': return t`No memories available in this chat.`;
        default: return t`No memories.`;
    }
}

/** Shows how many memories there are, and how much space the pinned ones take. */
async function showSummary() {
    const { view, isLoaded, isComplete, count, pinned } = manager;
    const current = manager.summary = {};
    if (!isLoaded) {
        getPart('summary').text('');
        return;
    }
    const parts = [isComplete ? t`Memories: ${count}` : t`Counting…`];
    if (pinned.length) {
        const tokens = view === 'known' ? await getTokenCountAsync(pinned.map(x => `- ${x}`).join('\n')) : 0;
        parts.push(tokens ? t`Pinned: ${pinned.length} (~${tokens} tokens)` : t`Pinned: ${pinned.length}`);
    }
    // Something else may be shown since the tokens were counted.
    if (manager.summary === current) {
        getPart('summary').text(parts.join(' · '));
    }
}

/**
 * @param {string} action Action of a button in the list
 * @param {string} id Id of the memory
 */
function focusAction(action, id) {
    getPart('list').find(`[data-action="${action}"]`).filter((_, x) => x.dataset.id === id).first().trigger('focus');
}

/**
 * @param {Entry} entry Entry
 * @returns {JQuery} Its sources and what is remembered from them
 */
function createEntry(entry) {
    const states = { resting: t`Not learned yet`, waiting: t`Queued`, retaining: t`Learning…`, failed: t`Learning failed. Retrying automatically.`, lost: t`Missing in Hindsight` };
    return $('<div class="long_term_memory_entry"></div>').append(
        entry.isSummary ? $('<small></small>').text(t`Summary`) : [],
        entry.sources.length > MAX_SOURCES
            ? $('<details></details>').append($('<summary></summary>').text(t`From ${entry.sources.length} exchanges`), entry.sources.map(createSource))
            : entry.sources.map(createSource),
        entry.facts.length ? entry.facts.map(fact => createFact(fact, entry)) : $('<i></i>').text(states[entry.state] ?? ''),
    );
}

/**
 * @param {object} source Where a memory comes from
 * @returns {JQuery} Its description. It leads to the messages if they are still there
 */
function createSource(source) {
    const text = describeSource(source);
    if (source.note || source.isDeleted) {
        return $('<small class="long_term_memory_source"></small>').text(text);
    }
    return $('<button type="button" class="long_term_memory_source" data-action="go"></button>')
        .attr({ 'data-id': source.id, title: t`Go to messages` }).data('source', source).text(text);
}

/**
 * @param {string} action Name of the action
 * @param {string} icon Icon
 * @param {string} title What it does
 * @param {string} id Id of the memory
 * @returns {JQuery} Button
 */
const createButton = (action, icon, title, id) => $('<button type="button" class="menu_button fa-solid"></button>').addClass(icon).attr({ 'data-action': action, 'data-id': id, title, 'aria-label': title });

/**
 * @param {Entry['facts'][number]} fact What is remembered
 * @param {Entry} entry Entry that it belongs to
 * @returns {JQuery} The text with its buttons
 */
function createFact(fact, entry) {
    const { id, text, isPinned, isEdited, isForgotten } = fact;
    if (manager.editing === id && id) {
        return createEditor(fact, entry.sources[0]);
    }
    const row = $('<div class="long_term_memory_fact"></div>').toggleClass('is_pinned', isPinned && !isForgotten);
    if (isForgotten) {
        return row.append($('<i></i>').text(t`Deleted`), $('<button type="button" class="menu_button" data-action="restore"></button>').attr('data-id', id).text(t`Undo`));
    }
    const content = $('<div></div>').text(text);
    if (isEdited) {
        content.append(' ', $('<small></small>').text(t`(edited)`));
    }
    // A summary is made from other memories. Those can be changed.
    return row.append(content, id ? $('<div class="long_term_memory_actions"></div>').append(
        createButton('pin', 'fa-thumbtack', isPinned ? t`Unpin` : t`Pin to always include in the prompt`, id)
            .toggleClass('toggleEnabled', isPinned).attr('aria-pressed', String(isPinned)),
        createButton('edit', 'fa-pencil', t`Edit`, id),
        createButton('forget', 'fa-trash-can', t`Delete`, id),
    ) : []);
}

/**
 * @param {{ id: string, text: string }} fact What is edited. Something new has the id NEW
 * @param {object} [source] Where it comes from
 * @returns {JQuery} Fields to write it
 */
function createEditor({ id, text }, source) {
    const isNew = id === NEW;
    const openChat = getOpenChat();
    // Who it is about stays the same, also if another chat is open.
    const owner = { ...(source?.avatar || source?.group ? source : openChat), persona: source?.persona ?? getPersona(), file: source?.file };
    const hasOwner = !!owner.avatar || !!owner.group;
    const isPossible = { relationship: hasOwner, character: hasOwner, persona: true, chat: !!openChat || !!source?.file, global: true };
    const options = SCOPES.filter(x => isPossible[x]).map(scope => $('<option></option>').val(scope).text(describeScope(scope, owner)));
    const isLearned = !isNew && !source.note;
    if (isLearned) {
        options.unshift($('<option value=""></option>').text(t`Same as the original chat`));
    }
    const hint = $('<small></small>').text(t`The memory is kept when its messages or chat are deleted.`).hide();
    const scope = $('<select class="text_pole" data-part="scope"></select>').attr('title', t`Scope`).append(options)
        .val(isLearned ? '' : source?.note ?? (hasOwner ? 'relationship' : 'global'))
        .on('change', () => {
            hint.toggle(isLearned && !!scope.val());
            showEditor();
        });
    const pin = $('<input type="checkbox" data-part="pin">');
    return $('<div class="long_term_memory_editor"></div>').append(
        $('<textarea class="text_pole textarea_compact" rows="3" data-part="text"></textarea>')
            .attr({ maxlength: MAX_TEXT_LENGTH, placeholder: t`Memory text`, 'aria-label': t`Memory text` }).val(text),
        scope,
        hint,
        isNew ? $('<label class="checkbox_label"></label>').append(pin, $('<span></span>').text(t`Always include in the prompt`)) : [],
        $('<div class="flex-container"></div>').append(
            $('<button type="button" class="menu_button menu_button_icon" data-action="save"></button>').attr('data-id', id).text(isNew ? t`Add` : t`Save`),
            $('<button type="button" class="menu_button menu_button_icon" data-action="cancel"></button>').attr('data-id', id).text(t`Cancel`),
        ),
    );
}

/** @param {string|null} id What to edit from now on, NEW for something new, null for nothing */
function setEditing(id) {
    manager.editing = id;
    getPart('new').empty().append(id === NEW ? createEditor({ id, text: '' }) : []);
    show();
    manager.content.find('.long_term_memory_editor textarea').trigger('focus');
    showEditor();
}

/** Scrolls to the editor. The focus alone only shows the text, and not the buttons below it. */
const showEditor = () => manager.content.find('.long_term_memory_editor')[0]?.scrollIntoView({ block: 'nearest' });

// What the user does

/**
 * @param {string} id Id of a memory
 * @returns {Entry['facts'][number]} The memory
 */
const findFact = id => manager.entries.flatMap(x => x.facts).find(x => x.id === id);

/**
 * Shows a change without loading everything again, so that nothing moves away.
 * @param {string} id Id of the memory
 * @param {{ isPinned?: boolean, isForgotten?: boolean }} changes What is different now
 */
async function changeShown(id, changes) {
    // The list may have been loaded again while the change was saved.
    const fact = findFact(id);
    if (!fact) {
        await load();
        return;
    }
    const isPinned = () => fact.isPinned && !fact.isForgotten;
    const before = { isPinned: isPinned(), isForgotten: !!fact.isForgotten };
    Object.assign(fact, changes);
    manager.count += Number(before.isForgotten) - Number(!!fact.isForgotten);
    if (before.isPinned !== isPinned()) {
        const index = manager.pinned.indexOf(fact.text);
        manager.pinned = isPinned() ? [...manager.pinned, fact.text] : manager.pinned.filter((_, i) => i !== index);
    }
    show();
}

/** Tells that a memory is not there any more, and shows what is. */
async function showMissing() {
    toastr.info(t`Memory no longer exists.`, t`Long-term Memory`);
    manager.editing = null;
    await load();
}

/** Saves what is written in the editor. */
async function save() {
    const id = manager.editing;
    const editor = manager.content.find('.long_term_memory_editor');
    const text = String(editor.find('[data-part="text"]').val()).trim();
    const scope = String(editor.find('[data-part="scope"]').val());
    if (!text) {
        editor.find('textarea').trigger('focus');
        return;
    }
    if (id === NEW) {
        if (!await add(text, { scope: /** @type {any} */ (scope), isPinned: editor.find('[data-part="pin"]').prop('checked') })) {
            toastr.info(t`Send a message first.`, t`Long-term Memory`);
            return;
        }
        // Where it can be seen
        manager.view = manager.view === 'all' || scope === 'global' && !getOpenChat() ? 'all' : 'known';
        setEditing(null);
        await load();
        return;
    }
    const newId = await edit(id, { text, ...(scope ? { scope: /** @type {any} */ (scope) } : {}) });
    if (!newId) {
        await showMissing();
        return;
    }
    Object.assign(findFact(id) ?? {}, { id: newId, text });
    setEditing(null);
    focusAction('edit', newId);
    await load();
}

/**
 * Opens the chat that a memory comes from, and goes to its messages.
 * @param {object} source Where it comes from
 */
async function goTo({ avatar, group, file, first, isOpenChat }) {
    await manager.popup.completeCancelled();
    if (!isOpenChat) {
        if (group) {
            const id = groups.find(x => String(x.id) === group)?.id;
            await openGroupById(id);
            if (getOpenChat()?.group === group && getCurrentChatId() !== file) {
                await openGroupChat(id, file);
            }
        } else {
            await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
            if (getOpenChat()?.avatar === avatar && getCurrentChatId() !== file) {
                await openCharacterChat(file);
            }
        }
    }
    const openChat = getOpenChat();
    if (openChat?.file !== file || (openChat.group ?? openChat.avatar) !== (group ?? avatar)) {
        toastr.warning(t`Could not open chat ${file}.`, t`Long-term Memory`);
        return;
    }
    await executeSlashCommandsWithOptions(`/chat-jump ${first}`);
}

/** @param {boolean} learn Whether to learn or to forget the whole chat */
async function learnOrForgetChat(learn) {
    const { learns = false, unlearned = 0, unlearnedTokens: tokens = 0 } = status?.chat ?? {};
    if (learn && !unlearned) {
        toastr.info(learns ? t`No exchanges to learn.` : t`Learning is disabled for this chat.`, t`Long-term Memory`);
        return;
    }
    const target = tokens ? t`Sends ${unlearned} exchanges to Hindsight and its language model.` : t`Sends ${unlearned} exchanges to Hindsight.`;
    const isConfirmed = learn
        ? await Popup.show.confirm(t`Learn whole chat?`, `${target} ${describeUsage(tokens)}`)
        : await Popup.show.confirm(t`Delete all memories of this chat?`, null);
    if (isConfirmed) {
        await setChatLearned(learn);
        await load();
    }
}

/** @type {Record<string, (button: JQuery) => any>} */
const actions = {
    'learn-chat': () => learnOrForgetChat(true),
    'forget-chat': () => learnOrForgetChat(false),
    'cancel-learning': async () => {
        await cancelLearning();
        await load();
    },
    'only-pinned': () => {
        Object.assign(manager, { onlyPinned: !manager.onlyPinned, limit: PAGE_SIZE });
        return load();
    },
    'more': () => {
        manager.limit += PAGE_SIZE;
        return load();
    },
    'add': () => setEditing(manager.editing === NEW ? null : NEW),
    'edit': button => setEditing(button.attr('data-id')),
    'cancel': () => {
        const id = manager.editing;
        setEditing(null);
        id === NEW ? manager.content.find('[data-action="add"]').trigger('focus') : focusAction('edit', id);
    },
    'save': save,
    'go': button => goTo(button.data('source')),
    'pin': async button => {
        const fact = findFact(button.attr('data-id'));
        const isPinned = !fact.isPinned;
        if (!await edit(fact.id, { isPinned })) {
            return showMissing();
        }
        await changeShown(fact.id, { isPinned });
    },
    'forget': async button => {
        const fact = findFact(button.attr('data-id'));
        if (!await forget(fact.id)) {
            return showMissing();
        }
        await changeShown(fact.id, { isForgotten: true });
        focusAction('restore', fact.id);
    },
    'restore': async button => {
        const fact = findFact(button.attr('data-id'));
        if (!await restore(fact.id)) {
            return showMissing();
        }
        await changeShown(fact.id, { isForgotten: false });
        focusAction('forget', fact.id);
    },
};

/** Shows how the open chat takes part, and loads the memories again if something has changed. */
export function refreshManager() {
    if (!manager?.isOpen || !status) {
        return;
    }
    const { chat: state } = status;
    const mode = state?.mode ?? 'shared';
    manager.content.find('#long_term_memory_mode').prop('disabled', !state).not(':focus').val(mode);
    manager.content.find('#long_term_memory_chat_learns').prop({ checked: !!state?.learns, disabled: !state || mode === 'off' });
    const texts = [
        mode === 'off' ? t`Disabled` : state && !state.learns ? t`Learning disabled` : '',
        state ? t`${state.ready} of ${state.total} exchanges learned` : t`Nothing learned yet`,
    ];
    manager.content.find('[data-action="cancel-learning"]').toggle(!!status.requested);
    getPart('count').text(texts.filter(Boolean).join(' · '));

    if (manager.isLoaded && manager.signature !== getSignature() && !isBusy()) {
        void load().catch(error => console.warn('Long-term Memory:', error));
    }
}

/**
 * Shows the memories.
 * @param {() => Promise<void>} refreshStatus Loads the state of the memory and shows it
 */
export async function openManager(refreshStatus) {
    const hasChat = !!getOpenChat();
    const content = $(await renderExtensionTemplateAsync('long-term-memory', 'manager'));
    const popup = new Popup(content, POPUP_TYPE.DISPLAY, '', { wide: true, large: true, allowVerticalScrolling: true, leftAlign: true });
    manager = { content, popup, isOpen: true, view: hasChat ? lastView : 'all', entries: [], isLoaded: false, problem: '', owner: '', onlyPinned: false, limit: PAGE_SIZE, editing: null, signature: '', loading: null, summary: null, owners: [], personas: [], pinned: [], isComplete: false, hasMore: false, count: 0, empty: 0 };
    const opened = manager;
    // jQuery can only show and hide what is in the page.
    const closed = popup.show().then(() => { opened.isOpen = false; });
    content.find('[data-part="chat"]').toggle(hasChat);
    content.find('[data-view]').not('[data-view="all"]').prop('disabled', !hasChat);

    content.on('click', '[data-action]', event => attempt(async () => {
        const button = $(event.currentTarget);
        await actions[button.attr('data-action')](button);
        await refreshStatus();
    }));
    content.on('click', '[data-view]', event => attempt(async () => {
        Object.assign(manager, { view: event.currentTarget.dataset.view, owner: '', entries: [], isLoaded: false, hasMore: false, limit: PAGE_SIZE });
        lastView = hasChat ? manager.view : lastView;
        setEditing(null);
        $(event.currentTarget).trigger('focus');
        await load();
    }));
    content.on('input', '[data-part="search"]', debounce(() => attempt(() => {
        manager.limit = PAGE_SIZE;
        return load();
    }), debounce_timeout.quick));
    content.on('change', '[data-part="owner"]', () => attempt(() => {
        Object.assign(manager, { owner: String(getPart('owner').trigger('blur').val()), limit: PAGE_SIZE });
        return load();
    }));
    content.on('keydown', '.long_term_memory_editor', event => {
        const isSaving = event.key === 'Enter' && (event.ctrlKey || event.metaKey);
        if (isSaving || event.key === 'Escape') {
            // Escape would close the whole window.
            event.preventDefault();
            event.stopPropagation();
            manager.content.find(`[data-action="${isSaving ? 'save' : 'cancel'}"]`).trigger('click');
        }
    });
    for (const [selector, getChanges] of /** @type {[string, (element: JQuery) => any][]} */ ([
        ['#long_term_memory_mode', element => ({ mode: element.trigger('blur').val() })],
        ['#long_term_memory_chat_learns', element => ({ learn: element.prop('checked') })],
    ])) {
        content.find(selector).on('change', event => attempt(async () => {
            await setChat(getChanges($(event.currentTarget)));
            await refreshStatus();
        }));
    }

    show();
    await attempt(async () => {
        await refreshStatus();
        await load();
    });
    await closed;
}
