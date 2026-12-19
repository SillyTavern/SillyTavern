import {
    chat_metadata,
    eventSource,
    event_types,
    extension_prompt_roles,
    extension_prompt_types,
    getCurrentChatId,
    saveSettingsDebounced,
    setExtensionPrompt,
} from '../../../script.js';
import { debounce_timeout } from '../../constants.js';
import { extension_settings, renderExtensionTemplateAsync } from '../../extensions.js';
import { t } from '../../i18n.js';
import { setMemoryProvider } from '../../memory.js';
import { Popup, POPUP_RESULT } from '../../popup.js';
import { debounce, escapeHtml, timestampToMoment } from '../../utils.js';
import { ConnectionManagerRequestService } from '../shared.js';
import { registerCommands } from './commands.js';
import { openManager, refreshManager } from './manager.js';
import {
    add, attempt, edit, forget, getChat, getLastRecall, getOpenChat, getPersona, getState, isInUse, KEY, list, loadStatus, needsSetup, request, search,
    setChat, startRecall, status,
} from './memories.js';

const MODULE_NAME = 'long-term-memory';
const MEMORIES_PLACEHOLDER = '{{memories}}';
/** A long reply has little to do with the answer to it. Its end is what the user reacts to. */
const REPLY_QUERY_LENGTH = 200;
const STATUS_INTERVAL = 3000;
/** Like the choices of the user in a preset. Each API has its own word for it */
const LITTLE_THINKING = { reasoning_effort: 'min', show_thoughts: false };
/** Deleted chats that are named in the question about them */
const MAX_NAMES = 8;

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

let statusTimer = null;
/** Whether the user is being asked about deleted chats, or did not want to answer */
let isAsked = false;

/**
 * Gets the text to find memories for. Without names, because they would find everything about these two.
 * @param {object[]} messages Messages for the prompt
 * @returns {{ query: string, conversation: string }} What the user said last, and the last messages together
 */
function getQuery(messages) {
    const last = messages.slice(-settings.query_messages);
    const getText = message => message.is_user ? message.mes : message.mes.slice(-REPLY_QUERY_LENGTH);
    const newest = last.findLast(x => x.is_user) ?? last[last.length - 1];
    return { query: newest ? getText(newest) : '', conversation: last.map(getText).join('\n') };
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
    if (type === 'quiet' || !isInUse()) {
        return;
    }
    const chatId = getCurrentChatId();
    const result = startRecall();
    if (!settings.recall) {
        return;
    }
    try {
        const { memories, problem = '' } = await request('recall', {
            chat: getOpenChat(),
            persona: getPersona(),
            ...getQuery(messages),
            // The chat starts to leave the prompt at this message. A new chat has no value yet, and fits completely.
            contextStart: Number(chat_metadata.lastInContextMessageId) || 0,
            maxTokens: settings.max_tokens,
            withPinned: true,
        });
        result.problem = problem;
        // The user may have opened another chat in the meantime.
        if (getCurrentChatId() !== chatId || !memories.length) {
            return;
        }
        result.memories = memories;
        // Macros that someone wrote in a chat must not run again here.
        const text = memories.map(formatMemory).join('\n').replaceAll(/\{(?=\{)/g, '{ ');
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

/** @returns {string} What the user has to do before memory can be used */
function getSetupProblem() {
    const { state, problem, canInstall } = status.installation;
    if (!status.settings.local) {
        return t`Not set up yet. Enter the address of Hindsight and connect.`;
    }
    if (state === 'installed') {
        return t`Not set up yet. Choose a connection for the language model.`;
    }
    if (state === 'busy') {
        return describeInstallation();
    }
    if (state === 'unavailable') {
        return `${problem} ${t`You can use Hindsight on another server.`}`;
    }
    const text = state === 'outdated' ? t`Hindsight has to be updated. Your memories stay.` : t`Hindsight is not installed on this computer yet.`;
    const help = problem ? t`It did not work: ${problem}` : canInstall ? '' : t`An administrator of SillyTavern can do that. You can also use another server.`;
    return `${text} ${help}`.trim();
}

/** @returns {string} How far the installation is */
function describeInstallation() {
    const { progress } = status.installation;
    if (progress?.type !== 'progress') {
        return t`Please wait…`;
    }
    const steps = {
        tool: t`Getting the installer`,
        python: t`Downloading Python`,
        packages: t`Downloading Hindsight`,
        model: t`Downloading the search model`,
        check: t`Preparing the database`,
    };
    const percent = typeof progress.percent === 'number' ? ` ${progress.percent}%` : '';
    return `${t`Step ${progress.number} of ${progress.steps}`}: ${steps[progress.step] ?? progress.step}${percent}`;
}

/** @returns {{ text: string, isProblem: boolean }} What to tell the user about the connection and the progress */
function describeStatus() {
    if (!status) {
        return { text: t`The state of the memory could not be loaded.`, isProblem: true };
    }
    if (needsSetup()) {
        return { text: getSetupProblem(), isProblem: status.settings.local && !!status.installation.problem };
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
    await loadStatus();
    const { text, isProblem } = describeStatus();
    const elements = $('.long_term_memory_status');
    elements.text(text).toggleClass('has_problem', isProblem);
    $('#long_term_memory_enabled').prop('checked', !!status?.settings.enabled);
    showServerSettings();
    refreshManager();
    clearTimeout(statusTimer);
    if (elements.is(':visible')) {
        statusTimer = setTimeout(refreshStatus, STATUS_INTERVAL);
    }
    if (status?.undecided.length && !isAsked) {
        void attempt(askAboutDeleted);
    }
}

/** Asks what happens to the memories of chats that were deleted. Until then, they stay. */
async function askAboutDeleted() {
    isAsked = true;
    const chats = status.undecided;
    const names = chats.slice(0, MAX_NAMES).map(x => `<li>${escapeHtml(x.file)} <small>(${t`${x.count} exchanges`})</small></li>`);
    const more = chats.length > MAX_NAMES ? `<li>${t`and ${chats.length - MAX_NAMES} more`}</li>` : '';
    const answer = await Popup.show.confirm(
        t`Forget the deleted chats too?`,
        `${t`Your characters still remember what happened there.`}<ul class="justifyLeft">${names.join('')}${more}</ul>`,
        { okButton: t`Forget`, cancelButton: t`Keep the memories` },
    );
    // Closed without an answer. The question comes back when the page is loaded again.
    if (answer === POPUP_RESULT.CANCELLED) {
        return;
    }
    await request('decide-deleted', { ids: chats.map(x => x.id), keep: answer !== POPUP_RESULT.AFFIRMATIVE });
    isAsked = false;
    await refreshStatus();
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
    $('#long_term_memory_deleted_chats').prop('disabled', !status).not(':focus').val(status?.settings.deletedChats ?? 'forget');

    const { state, canInstall, canRemove } = status?.installation ?? {};
    $('#long_term_memory_install').toggle(!!canInstall && ['missing', 'outdated'].includes(state))
        .find('span').text(state === 'outdated' ? t`Update Hindsight` : t`Install Hindsight`);
    $('#long_term_memory_cancel_install').toggle(!!canInstall && state === 'busy');
    $('#long_term_memory_uninstall').toggle(!!canInstall && !!canRemove);
}

async function installHindsight() {
    const isUpdate = status.installation.state === 'outdated';
    const texts = [
        t`Hindsight is the program that keeps the memories. SillyTavern downloads it and everything that it needs from PyPI, GitHub and Hugging Face. That is about 900 MB and takes a few minutes.`,
        t`It needs about 2 GB on the disk. While memory is on, it runs next to SillyTavern and needs more than 1 GB of memory.`,
        t`Everything stays in the data folder of SillyTavern, and you can remove it here again. Only this computer can reach it, and it does not contact anyone by itself.`,
    ];
    const isConfirmed = await Popup.show.confirm(
        isUpdate ? t`Update Hindsight?` : t`Install Hindsight on this computer?`,
        texts.map(x => `<p>${x}</p>`).join(''),
        { okButton: isUpdate ? t`Update` : t`Install`, cancelButton: t`Cancel` },
    );
    if (isConfirmed) {
        await request('installation/install');
        await refreshStatus();
    }
}

async function uninstallHindsight() {
    const isConfirmed = await Popup.show.confirm(
        t`Remove Hindsight from this computer?`,
        t`The memories of all users stay on the disk, but nobody can use them until Hindsight is installed again.`,
        { okButton: t`Remove`, cancelButton: t`Cancel` },
    );
    if (isConfirmed) {
        await request('installation/remove');
        await refreshStatus();
    }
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

/**
 * @param {boolean} isEnabled Whether memory is used
 * @returns {Promise<boolean>} Whether it is on now
 */
async function setEnabled(isEnabled) {
    if (isEnabled && status && needsSetup()) {
        $('#long_term_memory_enabled').prop('checked', false);
        toastr.info(getSetupProblem(), t`Long-term Memory`);
        return false;
    }
    await saveServerSettings({ enabled: isEnabled });
    return !!status?.settings.enabled;
}

/**
 * Tells the server which connection it can use. It needs a copy, because it also learns while no browser is open.
 * @param {import('../connection-manager/index.js').ConnectionProfile} [profile] Connection Profile, none to stop using one
 */
async function saveModel(profile) {
    // Picking out facts is easy. Thinking about it first takes several times as long, costs more, and did not make it better.
    const model = profile ? { profile: profile.id, name: profile.name, ...await ConnectionManagerRequestService.getConnectionRequest(profile.id, LITTLE_THINKING) } : null;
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

async function openMemories() {
    if (!status?.settings.enabled) {
        toastr.info(t`Long-term Memory is off. You can turn it on in the Extensions menu.`, t`Long-term Memory`);
        return;
    }
    await openManager(refreshStatus);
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
            .append($('<div class="fa-solid fa-brain extensionsMenuExtensionButton"></div>'), $('<span></span>').text(t`Memories`)),
    ));
    loadSettings();

    $('#long_term_memory_connect').on('click', () => attempt(connect));
    $('#long_term_memory_enabled').on('change', event => attempt(async () => {
        if (await setEnabled($(event.currentTarget).prop('checked'))) {
            await offerToReplaceVectors();
        }
    }));
    $('#long_term_memory_install').on('click', () => attempt(installHindsight));
    $('#long_term_memory_cancel_install').on('click', () => attempt(async () => {
        await request('installation/cancel');
        await refreshStatus();
    }));
    $('#long_term_memory_uninstall').on('click', () => attempt(uninstallHindsight));
    $('#long_term_memory_deleted_chats').on('change', event => attempt(() => saveServerSettings({ deletedChats: String($(event.currentTarget).trigger('blur').val()) })));
    for (const [id, name] of Object.entries(serverSwitches)) {
        $(`#long_term_memory_${id}`).on('change', event => attempt(() => saveServerSettings({ [name]: $(event.currentTarget).prop('checked') })));
    }
    $('#long_term_memory_server').on('change', event => attempt(() => saveServerSettings({ local: $(event.currentTarget).trigger('blur').val() === 'local' })));
    $('#long_term_memory_new_chats').on('change', event => attempt(() => saveServerSettings({ newChats: String($(event.currentTarget).trigger('blur').val()) })));
    $('#long_term_memory_clear').on('click', () => attempt(clearAll));
    $('#long_term_memory_open, #long_term_memory_wand').on('click', () => attempt(openMemories));
    $('.long_term_memory_settings .inline-drawer-toggle').on('click', () => void refreshStatus());

    registerCommands({ setEnabled, openMemories });
    setMemoryProvider({ getState, search, getUsed: () => getLastRecall().memories, list, add, edit, forget, getChat, setChat });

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
