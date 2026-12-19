import {
    chat_metadata,
    characters,
    eventSource,
    event_types,
    extension_prompt_roles,
    extension_prompt_types,
    getCurrentChatId,
    getRequestHeaders,
    name1,
    saveMetadata,
    saveSettingsDebounced,
    setExtensionPrompt,
    this_chid,
} from '../../../script.js';
import { debounce_timeout } from '../../constants.js';
import { extension_settings, renderExtensionTemplateAsync } from '../../extensions.js';
import { selected_group } from '../../group-chats.js';
import { t } from '../../i18n.js';
import { user_avatar } from '../../personas.js';
import { Popup, POPUP_TYPE } from '../../popup.js';
import { power_user } from '../../power-user.js';
import { debounce, timestampToMoment } from '../../utils.js';
import { ConnectionManagerRequestService } from '../shared.js';

const MODULE_NAME = 'long-term-memory';
/** Key of the settings, the prompt, and the choice for a chat in `chat_metadata`. The server reads the latter from the chat file. */
const KEY = 'long_term_memory';
const MEMORIES_PLACEHOLDER = '{{memories}}';
/** A long reply has little to do with the answer to it. Its end is what the user reacts to. */
const REPLY_QUERY_LENGTH = 200;
const STATUS_INTERVAL = 3000;

const defaultSettings = {
    recall: true,
    dates: false,
    max_tokens: 400,
    query_messages: 2,
    position: extension_prompt_types.IN_CHAT,
    depth: 4,
    role: extension_prompt_roles.SYSTEM,
    prompt: `[Memories of earlier events and conversations, from the oldest to the newest. They may be incomplete. If they contradict each other, the newer one is right. Use them where they fit:\n${MEMORIES_PLACEHOLDER}]`,
};

const settings = { ...defaultSettings };

/** Last answer of the server about its state */
let status = null;
/** Memories that were used for the last reply, and the chat they were used in */
let lastRecall = { chatId: null, memories: [], problem: '' };
let statusTimer = null;
/** Content of the panel while it is open */
let panel = null;

/**
 * @param {string} path Route
 * @param {object} [body] JSON body
 * @returns {Promise<any>} Answer. Throws with a message for the user if it did not work
 */
async function request(path, body = {}) {
    const response = await fetch(`/api/memory/${path}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        throw new Error(data?.error ?? response.statusText);
    }
    return data;
}

/**
 * Runs something that the user asked for, and tells them if it did not work.
 * @param {() => Promise<any>} action Action
 */
async function attempt(action) {
    try {
        await action();
    } catch (error) {
        console.error('Long-term Memory:', error);
        toastr.error(error.message, t`Long-term Memory`);
    }
}

/** @returns {{ avatar?: string, group?: string, file: string }|null} The open chat */
function getOpenChat() {
    const file = getCurrentChatId();
    if (!file) {
        return null;
    }
    return selected_group ? { group: String(selected_group), file } : { avatar: characters[this_chid].avatar, file };
}

/** @returns {string} Identity of the persona, in the form in which the server reads it from the messages */
function getPersona() {
    return user_avatar in power_user.personas ? `avatar:${user_avatar}` : `name:${name1}`;
}

/**
 * @param {object[]} messages Messages for the prompt
 * @returns {string} Text to find memories for. Without names, because they would find everything about these two
 */
function getQuery(messages) {
    return messages.slice(-settings.query_messages).map(x => x.is_user ? x.mes : x.mes.slice(-REPLY_QUERY_LENGTH)).join('\n');
}

/**
 * @param {object} memory Memory
 * @returns {string} Its line in the prompt
 */
function formatMemory({ text, date }) {
    const time = settings.dates && date ? timestampToMoment(date) : null;
    return `- ${time?.isValid() ? `(${time.format('ll')}) ` : ''}${text.replace(/\s+/g, ' ')}`;
}

/** @param {string} text Text to put into the prompt, empty to remove it */
function setPrompt(text) {
    setExtensionPrompt(KEY, text, settings.position, settings.depth, false, settings.role);
}

/**
 * Adds memories to the prompt. Called before each generation.
 * @param {object[]} messages Messages for the prompt
 * @param {number} _contextSize Size of the context
 * @param {function} _abort Stops the generation
 * @param {string} type Type of the generation
 */
async function recall(messages, _contextSize, _abort, type) {
    setPrompt('');
    const openChat = getOpenChat();
    if (type === 'quiet' || !status?.settings.enabled || !openChat) {
        return;
    }
    const chatId = getCurrentChatId();
    const result = lastRecall = { chatId, memories: [], problem: '' };
    if (!settings.recall) {
        return;
    }
    try {
        const { memories } = await request('recall', {
            chat: openChat,
            persona: getPersona(),
            query: getQuery(messages),
            // The chat starts to leave the prompt at this message. A new chat has no value yet, and fits completely.
            contextStart: Number(chat_metadata.lastInContextMessageId) || 0,
            maxTokens: settings.max_tokens,
        });
        // The user may have opened another chat in the meantime.
        if (getCurrentChatId() !== chatId || !memories.length) {
            return;
        }
        result.memories = memories;
        // Macros that someone wrote in a chat must not run again here.
        const text = memories.map(formatMemory).join('\n').replaceAll('{{', '{ {');
        setPrompt(settings.prompt.replace(MEMORIES_PLACEHOLDER, () => text));
    } catch (error) {
        // A reply without memories is better than none.
        console.warn('Long-term Memory:', error);
        result.problem = error.message;
    }
}

globalThis.longTermMemory_recall = recall;

/** Tells the server which chat is open and that something may have changed. It looks at the saved chats itself. */
async function sync() {
    if (!status?.settings.enabled) {
        return;
    }
    try {
        await request('open', { chat: getOpenChat() });
    } catch (error) {
        console.warn('Long-term Memory:', error);
    }
    await refreshStatus();
}

const syncDebounced = debounce(sync, debounce_timeout.relaxed);

/** @returns {string} What the user has to do before memory can be used, empty if nothing */
function getSetupProblem() {
    const { local, url, model, extract } = status.settings;
    if (!local) {
        return url ? '' : t`Not set up yet. Enter the address of Hindsight and connect.`;
    }
    if (!status.isInstalled) {
        return t`Hindsight is not installed. The setting memory.hindsightPython in config.yaml says where it is. You can also use another server.`;
    }
    return model || !extract ? '' : t`Not set up yet. Choose a connection for the language model.`;
}

/** @returns {{ text: string, isProblem: boolean }} What to tell the user about the connection and the progress */
function describeStatus() {
    if (!status) {
        return { text: t`The state of the memory could not be loaded.`, isProblem: true };
    }
    const setupProblem = getSetupProblem();
    if (setupProblem) {
        return { text: setupProblem, isProblem: false };
    }
    if (!status.settings.enabled) {
        return { text: t`Off. Nothing is learned or recalled.`, isProblem: false };
    }
    if (status.problem) {
        return { text: t`Waiting for Hindsight: ${status.problem}`, isProblem: true };
    }
    if (status.isStarting) {
        return { text: t`Hindsight is starting. The first time, this can take a few minutes.`, isProblem: false };
    }
    const parts = [t`${status.ready} learned`];
    if (!status.settings.learn) {
        parts.push(t`Learning is paused`);
    }
    if (status.waiting) {
        parts.push(t`${status.waiting} waiting`);
    }
    if (status.deleting) {
        parts.push(t`${status.deleting} being deleted`);
    }
    if (status.unreadable) {
        parts.push(t`${status.unreadable} chats can't be read`);
    }
    if (status.error) {
        parts.push(t`Hindsight could not learn something and tries again: ${status.error}`);
    }
    if (status.modelProblem) {
        parts.push(t`The language model did not answer: ${status.modelProblem}`);
    }
    return { text: parts.join(' · '), isProblem: !!status.error || !!status.unreadable || !!status.modelProblem };
}

/** Loads the state from the server and shows it, as long as someone can see it. */
async function refreshStatus() {
    clearTimeout(statusTimer);
    try {
        status = await request('status', { chat: getOpenChat() });
    } catch (error) {
        console.warn('Long-term Memory:', error);
        status = null;
    }
    const { text, isProblem } = describeStatus();
    const elements = $('.long_term_memory_status');
    elements.text(text).toggleClass('has_problem', isProblem);
    $('#long_term_memory_enabled').prop('checked', !!status?.settings.enabled);
    showServerSettings();
    showChatState();
    clearTimeout(statusTimer);
    if (elements.is(':visible')) {
        statusTimer = setTimeout(refreshStatus, STATUS_INTERVAL);
    }
}

/** Switches whose setting is on the server, because it learns without the browser. By id of the element */
const serverSwitches = { learn: 'learn', extract: 'extract', summarize: 'summarize', hidden: 'includeHidden' };

function showServerSettings() {
    for (const [id, name] of Object.entries(serverSwitches)) {
        $(`#long_term_memory_${id}`).prop({ checked: !!status?.settings[name], disabled: !status });
    }
    $('#long_term_memory_summarize').prop('disabled', !status?.settings.extract);
    const server = status?.settings.local ? 'local' : 'external';
    $('#long_term_memory_server').prop('disabled', !status).not(':focus').val(server);
    $('[data-memory-server]').each((_, element) => void $(element).toggle(element.dataset.memoryServer === server));
    $('#long_term_memory_new_chats').prop('disabled', !status).not(':focus').val(status?.settings.newChats ?? 'shared');
}

/**
 * Saves settings of the server.
 * @param {object} changes New values
 * @returns {Promise<boolean>} False if the user decided against it
 */
async function saveServerSettings(changes) {
    let { isSaved } = await request('settings', changes);
    if (!isSaved) {
        const isConfirmed = await Popup.show.confirm(
            t`Use another server?`,
            t`Everything that is remembered is sent to the other server and learned again there. This can take a while and cost money. The old server keeps its copy.`,
        );
        if (isConfirmed) {
            ({ isSaved } = await request('settings', { ...changes, sendAgain: true }));
        }
    }
    await refreshStatus();
    await sync();
    return isSaved;
}

/** Vector Storage can also bring back old messages. Both together fill the prompt with the same things twice. */
async function offerToReplaceVectors() {
    if (!extension_settings.vectors?.enabled_chats) {
        return;
    }
    const isConfirmed = await Popup.show.confirm(
        t`Turn off Vector Storage for chat messages?`,
        t`It also looks for old messages of a chat, so the same things would be in the prompt twice. Vector Storage for files, Data Bank and World Info stays as it is.`,
        { okButton: t`Turn off`, cancelButton: t`Keep both` },
    );
    if (isConfirmed) {
        $('#vectors_enabled_chats').prop('checked', false).trigger('input');
    }
}

async function connect() {
    const url = String($('#long_term_memory_url').val()).trim();
    if (!url) {
        toastr.info(t`Enter the address of Hindsight first.`, t`Long-term Memory`);
        return;
    }
    const { version } = await request('test', { url });
    if (await saveServerSettings({ url })) {
        toastr.success(t`Connected to Hindsight ${version}`, t`Long-term Memory`);
    }
    $('#long_term_memory_url').val(status?.settings.url ?? '');
}

/** @param {boolean} isEnabled Whether memory is used */
async function setEnabled(isEnabled) {
    const problem = isEnabled && status && getSetupProblem();
    if (problem) {
        $('#long_term_memory_enabled').prop('checked', false);
        toastr.info(problem, t`Long-term Memory`);
        return;
    }
    await saveServerSettings({ enabled: isEnabled });
    if (isEnabled) {
        await offerToReplaceVectors();
    }
}

/**
 * Tells the server which connection it can use. It needs a copy, because it also learns while no browser is open.
 * @param {import('../connection-manager/index.js').ConnectionProfile} [profile] Connection Profile, none to stop using one
 */
async function saveModel(profile) {
    const model = profile ? { profile: profile.id, name: profile.name, ...await ConnectionManagerRequestService.getConnectionRequest(profile.id) } : null;
    await request('model', { model });
    await refreshStatus();
}

/** Fills the list of connections, and sends the chosen one again in case it was changed elsewhere. */
async function setupModels() {
    const chosenId = status?.settings.model?.profile;
    try {
        ConnectionManagerRequestService.handleDropdown('#long_term_memory_model', chosenId, profile => attempt(() => saveModel(profile)));
    } catch (error) {
        console.warn('Long-term Memory:', error);
        $('#long_term_memory_model').prop('disabled', true).append($('<option></option>').text(t`Turn on the extension Connection Profiles first`));
        return;
    }
    if (chosenId) {
        await attempt(() => saveModel(ConnectionManagerRequestService.getSupportedProfiles().find(x => x.id === chosenId)));
    }
}

async function clearAll() {
    const isConfirmed = await Popup.show.confirm(
        t`Delete all memories?`,
        t`This also deletes what you wrote yourself. Your chats stay. It can't be undone, but SillyTavern can learn a chat again.`,
    );
    if (isConfirmed) {
        await request('clear');
        await refreshStatus();
    }
}

/**
 * @param {string} name Name of a part of the panel
 * @returns {JQuery} The part
 */
const getPart = name => panel.find(`[data-part="${name}"]`);

/**
 * @param {string[]} texts Lines
 * @param {string[]} details Where it comes from
 * @param {string|null} id Document id, null if it can't be forgotten alone
 * @returns {JQuery} Entry of a list
 */
function createItem(texts, details, id) {
    const content = $('<div></div>').append(texts.map(text => $('<p></p>').text(text)), details.map(text => $('<small></small>').text(text)));
    const item = $('<div class="long_term_memory_item"></div>').append(content);
    if (id) {
        item.append($('<div class="menu_button fa-solid fa-trash-can" data-action="forget"></div>').attr({ 'data-id': id, title: t`Forget this` }));
    }
    return item;
}

/**
 * @param {string} name Part of the panel
 * @param {JQuery[]} items Entries
 * @param {string} emptyText Text if there are none
 */
function showItems(name, items, emptyText) {
    getPart(name).empty().append(items.length ? items : $('<small></small>').text(emptyText));
}

/**
 * @param {object} source Source of a memory
 * @returns {string} Description
 */
function describeSource(source) {
    if (source.note) {
        return t`Written by you`;
    }
    const date = timestampToMoment(source.date);
    const messages = t`messages ${source.first}–${source.last}`;
    return [source.isOpenChat ? t`This chat` : source.file, messages, date.isValid() ? date.format('ll') : ''].filter(Boolean).join(', ');
}

function showChatState() {
    if (!panel || !status) {
        return;
    }
    const { chat: state, notes } = status;
    panel.find('#long_term_memory_mode').prop('disabled', !state).not(':focus').val(state?.mode ?? 'shared');
    getPart('count').text(state ? t`${state.ready} of ${state.total} exchanges are learned.` : t`Nothing is learned from this chat yet.`);

    const scopes = Object.fromEntries(getPart('scope').find('option').toArray().map(x => [$(x).val(), $(x).text()]));
    const openChat = getOpenChat();
    const isHere = note => (!note.persona || note.persona === getPersona())
        && (note.scope !== 'chat' || note.isOpenChat)
        && (!['character', 'relationship'].includes(note.scope) || (note.group ?? note.avatar) === (openChat?.group ?? openChat?.avatar));
    showItems('notes', notes.filter(isHere).map(x => createItem([x.text], [scopes[x.scope]], x.id)), '');
}

async function showLearned() {
    const { exchanges } = await request('list', { chat: getOpenChat() });
    if (!panel) {
        return;
    }
    const states = { resting: t`Learned as soon as the chat goes on, so you can still swipe`, waiting: t`Waiting`, retaining: t`Being learned`, failed: t`Failed, tries again`, ready: t`Nothing worth remembering` };
    showItems('learned', exchanges.map(x => createItem(x.facts.length ? x.facts : [states[x.state]], [describeSource(x)], x.id)), t`Nothing yet.`);
}

function showRecalled() {
    const isHere = lastRecall.chatId === getCurrentChatId();
    const emptyText = !settings.recall ? t`Memories are not used in replies. You can change this in the settings of Long-term Memory.`
        : isHere && lastRecall.problem ? t`Hindsight could not be asked: ${lastRecall.problem}` : t`None.`;
    const memories = isHere ? lastRecall.memories : [];
    showItems('recalled', memories.map(({ text, sources }) => createItem([text], sources.map(describeSource), sources.length === 1 ? sources[0].id : null)), emptyText);
}

/** @param {string} mode One of the options of the panel */
async function setChatMode(mode) {
    chat_metadata[KEY] = { mode, chat: chat_metadata.integrity };
    await saveMetadata();
    await sync();
}

/** @param {boolean} learn Whether to learn or to forget the whole chat */
async function setChatLearned(learn) {
    const total = status?.chat?.total ?? 0;
    const isConfirmed = learn
        ? await Popup.show.confirm(t`Learn the whole chat?`, t`${total} exchanges are sent to Hindsight and its language model. This can take a while and cost money.`)
        : await Popup.show.confirm(t`Forget this chat?`, t`The messages stay. What you write from now on is learned again.`);
    if (isConfirmed) {
        await request('learn-chat', { chat: getOpenChat(), learn });
    }
}

/** @type {Record<string, (button: JQuery) => Promise<any>>} */
const panelActions = {
    'learn': () => setChatLearned(true),
    'forget-chat': () => setChatLearned(false),
    'forget': async button => {
        const id = button.attr('data-id');
        await request('forget', { id });
        lastRecall.memories = lastRecall.memories.filter(x => !x.sources.some(source => source.id === id));
    },
    'add-note': async () => {
        const text = String(getPart('note').val()).trim();
        if (!text) {
            return;
        }
        const { isSaved } = await request('note', { text, scope: getPart('scope').val(), chat: getOpenChat(), persona: getPersona() });
        if (isSaved) {
            getPart('note').val('');
        } else {
            toastr.info(t`Write something in the chat first.`, t`Long-term Memory`);
        }
    },
};

async function openPanel() {
    if (!getOpenChat()) {
        toastr.info(t`Open a chat first.`, t`Long-term Memory`);
        return;
    }
    if (!status?.settings.enabled) {
        toastr.info(t`Long-term Memory is off. You can turn it on in the Extensions menu.`, t`Long-term Memory`);
        return;
    }
    panel = $(await renderExtensionTemplateAsync(MODULE_NAME, 'panel'));
    const refresh = async () => {
        showRecalled();
        await refreshStatus();
        await showLearned();
    };
    panel.on('click', '[data-action]', event => attempt(async () => {
        const button = $(event.currentTarget);
        await panelActions[button.attr('data-action')](button);
        await refresh();
    }));
    panel.find('#long_term_memory_mode').on('change', event => attempt(async () => {
        await setChatMode(String($(event.currentTarget).trigger('blur').val()));
        await refresh();
    }));
    const popup = new Popup(panel, POPUP_TYPE.DISPLAY, '', { wide: true, allowVerticalScrolling: true });
    const closed = popup.show();
    await attempt(refresh);
    await closed;
    panel = null;
}

function loadSettings() {
    extension_settings[KEY] = Object.assign(settings, extension_settings[KEY]);
    for (const name of ['recall', 'dates']) {
        $(`#long_term_memory_${name}`).prop('checked', settings[name]).on('change', event => {
            settings[name] = $(event.currentTarget).prop('checked');
            saveSettingsDebounced();
        });
    }
    /** @type {[string, string, number, number][]} */
    const numbers = [['tokens', 'max_tokens', 50, 8000], ['query', 'query_messages', 1, 10], ['depth', 'depth', 0, 9999]];
    for (const [id, name, min, max] of numbers) {
        $(`#long_term_memory_${id}`).val(settings[name]).on('input', event => {
            const text = String($(event.currentTarget).val());
            const value = Math.round(Number(text));
            settings[name] = text && Number.isFinite(value) ? Math.min(Math.max(value, min), max) : defaultSettings[name];
            saveSettingsDebounced();
        });
    }
    $(`input[name="long_term_memory_position"][value="${settings.position}"]`).prop('checked', true);
    $('input[name="long_term_memory_position"]').on('change', event => {
        settings.position = Number($(event.currentTarget).val());
        saveSettingsDebounced();
    });
    $('#long_term_memory_role').val(settings.role).on('change', event => {
        settings.role = Number($(event.currentTarget).val());
        saveSettingsDebounced();
    });
    $('#long_term_memory_prompt').val(settings.prompt).on('input', event => {
        const text = String($(event.currentTarget).val());
        // Without the placeholder, the memories would be missing.
        settings.prompt = text.includes(MEMORIES_PLACEHOLDER) ? text : defaultSettings.prompt;
        saveSettingsDebounced();
    });
}

export async function init() {
    $('#extensions_settings2').append(await renderExtensionTemplateAsync(MODULE_NAME, 'settings'));
    $('#extensionsMenu').append($('<div id="long_term_memory_wand_container" class="extension_container"></div>').append(
        $('<div id="long_term_memory_wand" class="list-group-item flex-container flexGap5 interactable" tabindex="0"></div>')
            .append($('<div class="fa-solid fa-brain extensionsMenuExtensionButton"></div>'), $('<span></span>').text(t`Memories of this chat`)),
    ));
    loadSettings();

    $('#long_term_memory_connect').on('click', () => attempt(connect));
    $('#long_term_memory_enabled').on('change', event => attempt(() => setEnabled($(event.currentTarget).prop('checked'))));
    for (const [id, name] of Object.entries(serverSwitches)) {
        $(`#long_term_memory_${id}`).on('change', event => attempt(() => saveServerSettings({ [name]: $(event.currentTarget).prop('checked') })));
    }
    $('#long_term_memory_server').on('change', event => attempt(() => saveServerSettings({ local: $(event.currentTarget).trigger('blur').val() === 'local' })));
    $('#long_term_memory_new_chats').on('change', event => attempt(() => saveServerSettings({ newChats: String($(event.currentTarget).trigger('blur').val()) })));
    $('#long_term_memory_clear').on('click', () => attempt(clearAll));
    $('#long_term_memory_open, #long_term_memory_wand').on('click', () => attempt(openPanel));
    $('.long_term_memory_settings .inline-drawer-toggle').on('click', () => void refreshStatus());

    await refreshStatus();
    $('#long_term_memory_url').val(status?.settings.url ?? '');
    await setupModels();

    const events = [
        event_types.CHAT_CHANGED, event_types.CHAT_DELETED, event_types.GROUP_CHAT_DELETED, event_types.CHARACTER_DELETED,
        event_types.MESSAGE_SENT, event_types.MESSAGE_RECEIVED, event_types.MESSAGE_UPDATED, event_types.MESSAGE_DELETED, event_types.MESSAGE_SWIPED,
    ];
    events.forEach(event => eventSource.on(event, () => syncDebounced()));
    syncDebounced();
}
