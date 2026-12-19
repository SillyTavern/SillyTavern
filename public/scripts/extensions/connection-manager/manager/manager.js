import { event_types, eventSource } from '../../../../script.js';
import { isCompletionProfile } from '../../../connection-profiles/model.js';
import { renderExtensionTemplateAsync } from '../../../extensions.js';
import { t } from '../../../i18n.js';
import { Popup, POPUP_TYPE } from '../../../popup.js';
import { debounce, download, getFileText } from '../../../utils.js';
import { debounce_timeout } from '../../../constants.js';
import { editDecisionModel } from '../../decision-models/editor.js';
import { accountStorage } from '../../../util/AccountStorage.js';
import { redraw } from './dom.js';
import { renderDetail } from './detail.js';
import { renderLibrary } from './library.js';
import { renderLive } from './live-panel.js';
import { getLoadedSetup, readLiveSetup, restoreLoadedSetup, revertToProfile, setGenerationValue } from './live.js';
import { readAssistAnswer } from './assist.js';
import { findDependents } from './dependents.js';
import { chooseConnection, chooseForStack } from './dialogs.js';
import { chooseExport, confirmImpact, editDescription, editPartial, editRoute } from './editors.js';
import { findSuggestions } from './organize.js';
import { confirmAssistance, renderOrganize } from './organize-view.js';
import { confirmLiveTest } from './special.js';

const FAVORITES_KEY = 'ConnectionProfiles_favorites';
const DISMISSED_KEY = 'ConnectionProfiles_dismissedSuggestions';

/** Everything that can change what the manager and the drawer show */
export const REFRESH_EVENTS = [
    event_types.CONNECTION_PROFILE_LOADED,
    event_types.CONNECTION_PROFILE_CREATED,
    event_types.CONNECTION_PROFILE_UPDATED,
    event_types.CONNECTION_PROFILE_DELETED,
    event_types.MAIN_API_CHANGED,
    event_types.DECISION_PROFILE_CHANGED,
    event_types.CHATCOMPLETION_SOURCE_CHANGED,
    event_types.CHATCOMPLETION_MODEL_CHANGED,
    event_types.PRESET_CHANGED,
    event_types.ONLINE_STATUS_CHANGED,
    event_types.SETTINGS_UPDATED,
];

/** @returns {Set<string>} Ids of the favorite profiles */
export function readFavorites() {
    return new Set(readList(FAVORITES_KEY));
}

/**
 * The window to look at, compare and use connection profiles.
 * Looking at a profile never applies it or changes a setting.
 */
export class ConnectionProfileManager {
    /** @type {import('./operations.js').ProfileOperations} */
    operations;
    /** @type {string|null} Id of the profile in the middle */
    viewedId = null;
    /** @type {string} Open tab of the profile view */
    tab = 'stack';
    /** @type {string} Search text */
    query = '';
    /** @type {string|null} Profile to compare with; null is the live setup */
    compareId = null;
    /** @type {boolean} Whether the comparison also lists equal settings */
    showEqual = false;
    /** @type {Set<string>} Ids of favorite profiles */
    favorites = new Set();
    /** @type {import('./live.js').LiveSetup|null} Setup in use */
    live = null;
    /** @type {boolean} Whether an action is running */
    busy = false;

    /** @type {boolean} Whether the suggestions are shown instead of a profile */
    isOrganizing = false;
    /** @type {Map<string, Set<string>>} Profiles the user took out of a suggestion, by suggestion id */
    leftOut = new Map();
    /** @type {Map<string, string>} Opinion of a model about the suggestions, by suggestion id */
    assistance = new Map();
    /** @type {{message: string, undo: () => Promise<void>}|null} The last change made from a suggestion */
    undoOrganize = null;

    /** @type {import('../../decision-models/routing.js').RouteTest|null} Result of the last check of an adaptive profile */
    routeTest = null;
    /** @type {string} Chosen place to use an adaptive profile in */
    routeScope = 'global';

    /** @type {HTMLElement|null} */
    #root = null;
    /** @type {Popup|null} */
    #popup = null;
    /** Number of the last reading of the live setup, so an older one cannot overwrite a newer one */
    #revision = 0;
    #refreshSoon = debounce(() => this.#isEditing() ? this.#refreshSoon() : this.refresh(), debounce_timeout.quick);

    /**
     * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
     */
    constructor(operations) {
        this.operations = operations;
    }

    /**
     * Opens the window with the selected profile.
     * @returns {Promise<void>} Resolves when the window is closed
     */
    async open() {
        if (this.#popup) return;
        const content = $(await renderExtensionTemplateAsync('connection-manager', 'manager/manager'));
        this.#root = /** @type {HTMLElement} */(content.filter('.cpm')[0]);
        this.#root.querySelectorAll('[data-pane-button]').forEach((/** @type {HTMLElement} */ paneButton) => {
            paneButton.addEventListener('click', () => this.showPane(paneButton.dataset.paneButton));
        });

        this.favorites = readFavorites();
        this.isOrganizing = false;
        this.viewedId = this.operations.getSelectedId() ?? this.operations.list()[0]?.id ?? null;
        this.live = null;
        this.showPane(this.viewedId ? 'profile' : 'library');
        this.render();

        this.#popup = new Popup(this.#root, POPUP_TYPE.DISPLAY, '', { wider: true, large: true, leftAlign: true });
        this.#popup.dlg.classList.add('cpm-popup');
        REFRESH_EVENTS.forEach(event => eventSource.on(event, this.#refreshSoon));
        try {
            const closed = this.#popup.show();
            void this.refresh();
            await closed;
        } finally {
            REFRESH_EVENTS.forEach(event => eventSource.removeListener(event, this.#refreshSoon));
            this.#popup = null;
            this.#root = null;
        }
    }

    /**
     * Drawing again would throw away a number that is being typed, or drop a slider that is being moved.
     * @returns {boolean} Whether a control holds a value that is not used yet
     */
    #isEditing() {
        const control = document.activeElement;
        return control instanceof HTMLInputElement && Boolean(this.#root?.contains(control))
            && control.dataset.shown !== undefined && control.dataset.shown !== control.value;
    }

    /** Reads the live setup again and draws everything. */
    async refresh() {
        const revision = ++this.#revision;
        const live = await readLiveSetup();
        if (revision !== this.#revision) return;
        this.live = live;
        this.render();
    }

    /** Draws all three areas from the current state. */
    render() {
        if (!this.#root) return;
        // The viewed profile may have been deleted elsewhere
        if (this.viewedId && !this.getViewed()) {
            this.viewedId = this.operations.getSelectedId();
        }
        this.#drawRegion('library', () => renderLibrary(this));
        this.#drawRegion('profile', () => this.isOrganizing ? renderOrganize(this) : renderDetail(this));
        this.#drawRegion('live', () => renderLive(this));
        this.#root.classList.toggle('cpm-busy', this.busy);
    }

    /**
     * @param {string} name Name of the area
     * @param {() => Node[]} draw Creates the content
     */
    #drawRegion(name, draw) {
        const region = /** @type {HTMLElement} */(this.#root.querySelector(`[data-region="${name}"]`));
        try {
            redraw(region, draw());
        } catch (error) {
            // One broken record must not take the other areas with it
            console.error(`Could not show the area "${name}" of the connection profiles`, error);
            const message = document.createElement('p');
            message.className = 'cpm-empty';
            message.textContent = t`This could not be shown: ${error.message}`;
            redraw(region, [message]);
        }
    }

    /** @returns {Record<string, any>|undefined} Profile in the middle */
    getViewed() {
        return this.operations.list().find(profile => profile.id === this.viewedId);
    }

    /** @returns {Record<string, any>|undefined} Profile the live setup was loaded from */
    getSelected() {
        const id = this.operations.getSelectedId();
        return id ? this.operations.list().find(profile => profile.id === id) : undefined;
    }

    /**
     * Shows a profile without loading it.
     * @param {string} id Profile id
     */
    view(id) {
        this.viewedId = id;
        this.isOrganizing = false;
        if (this.compareId === id) this.compareId = null;
        this.showPane('profile');
        this.render();
    }

    /**
     * On narrow screens only one area is visible.
     * @param {string} pane 'library', 'profile' or 'live'
     */
    showPane(pane) {
        if (!this.#root) return;
        this.#root.dataset.pane = pane;
        this.#root.querySelectorAll('[data-pane-button]').forEach((/** @type {HTMLElement} */ paneButton) => {
            paneButton.setAttribute('aria-pressed', String(paneButton.dataset.paneButton === pane));
        });
    }

    /** @param {string} tab Tab to show */
    showTab(tab) {
        this.tab = tab;
        this.render();
    }

    /** @param {string} query Search text */
    search(query) {
        this.query = query;
        this.render();
    }

    /** @param {string} id Profile to compare with, or an empty string for the live setup */
    compareWith(id) {
        this.compareId = id || null;
        this.render();
    }

    /** @param {boolean} showEqual Whether to list equal settings too */
    setShowEqual(showEqual) {
        this.showEqual = showEqual;
        this.render();
    }

    /** @param {string} id Profile id */
    toggleFavorite(id) {
        // Forget favorites whose profile is gone
        const existing = new Set(this.operations.list().map(profile => profile.id));
        this.favorites = new Set([...this.favorites].filter(favorite => existing.has(favorite)));
        if (!this.favorites.delete(id)) this.favorites.add(id);
        accountStorage.setItem(FAVORITES_KEY, JSON.stringify([...this.favorites]));
        this.render();
    }

    /** @param {string} id Profile to load */
    async use(id) {
        const name = this.operations.list().find(profile => profile.id === id)?.name ?? '';
        if (await this.run(() => this.operations.use(id))) {
            this.#announce(t`"${name}" is in use.`);
        }
    }

    /** Sets everything back to what the selected profile has saved. */
    async restore() {
        await this.run(() => restoreLoadedSetup(this.operations));
    }

    /** @param {string} key Field to set back to the value that was loaded */
    async revert(key) {
        await this.run(() => revertToProfile(getLoadedSetup(this.operations), key));
    }

    /**
     * @param {string} key Generation setting
     * @param {any} value New value
     */
    async setGeneration(key, value) {
        await this.run(async () => setGenerationValue(key, value));
    }

    /**
     * Runs an action that changes something, then shows the new state. Only one runs at a time.
     * @param {() => Promise<void>} action The action
     * @returns {Promise<boolean>} Whether it succeeded
     */
    async run(action) {
        if (this.busy) return false;
        const focused = document.activeElement;
        const focusedKey = focused instanceof HTMLElement && this.#root?.contains(focused) ? focused.dataset.key : undefined;
        this.busy = true;
        this.render();
        let succeeded = false;
        try {
            await action();
            succeeded = true;
        } catch (error) {
            console.error('Connection profile action failed', error);
            toastr.error(error.message, t`Connection Profiles`);
        } finally {
            this.busy = false;
            await this.refresh();
            this.#restoreFocus(focusedKey);
        }
        return succeeded;
    }

    /**
     * A control loses the focus when it is disabled while its action runs, or drawn again behind a dialog.
     * @param {string|undefined} key Control that had the focus
     */
    #restoreFocus(key) {
        if (key && !this.#root?.contains(document.activeElement)) this.#focus(key);
    }

    /**
     * Moves the focus to where the user goes on after a dialog, also if the button that opened the dialog has it again.
     * @param {string} key Control
     */
    #focus(key) {
        const control = /** @type {HTMLElement|null} */(this.#root?.querySelector(`[data-key="${CSS.escape(key)}"]`));
        (control ?? this.#root)?.focus({ preventScroll: true });
    }

    /**
     * Creates a partial profile from the live setup, or edits an existing one.
     * @param {Record<string, any>} [profile] Existing partial profile
     */
    async editPartial(profile) {
        // The last change may not have arrived here yet
        await this.refresh();
        const draft = await editPartial({ operations: this.operations, live: this.live, getSelected: () => this.getSelected() }, profile);
        if (!draft) return;
        let id;
        if (await this.run(async () => { id = await this.operations.savePartial(draft); })) {
            // On top of a profile, its place there is what matters next
            this.tab = draft.stackOn ? 'stack' : 'settings';
            this.view(draft.stackOn ?? id);
            this.#focus(draft.stackOn ? 'stack' : 'edit');
            this.#announce(t`"${draft.name}" saved.`);
        }
    }

    /** @param {Record<string, any>} profile Profile that gets another one on top */
    async addToStack(profile) {
        const choice = await chooseForStack(this.operations, profile);
        if (choice) await this.putOnTop(profile, choice.id, choice.isForNow);
    }

    /**
     * @param {Record<string, any>} profile Profile that gets another one on top
     * @param {string} id The other one
     * @param {boolean} isForNow Whether the stack of the profile is not changed
     */
    async putOnTop(profile, id, isForNow) {
        if (await this.run(() => isForNow ? this.operations.stackForNow(id) : this.operations.stack(profile.id, id))) {
            this.tab = 'stack';
            this.view(profile.id);
            this.#focus('stack');
            this.#announce(t`It is on top of "${profile.name}" now.`);
        }
    }

    /** @param {Record<string, any>} profile Profile that gets the connection of another one */
    async chooseConnection(profile) {
        const id = await chooseConnection(this.operations, profile);
        if (id && await this.run(() => this.operations.setConnection(profile.id, id))) this.#focus('unshare-connection');
    }

    /** @returns {ReturnType<typeof findSuggestions>} What could be organized, without what the user dismissed */
    getSuggestions() {
        // Without a way to apply them, suggestions would lead nowhere
        return this.operations.shareConnection ? findSuggestions(this.operations.list().filter(isCompletionProfile), readList(DISMISSED_KEY)) : [];
    }

    /** Shows the suggestions. */
    organize() {
        this.isOrganizing = true;
        this.showPane('profile');
        this.render();
    }

    /**
     * @param {string} suggestionId Suggestion
     * @param {string} profileId Profile
     * @param {boolean} isOut Whether the profile should not take part
     */
    leaveOut(suggestionId, profileId, isOut) {
        const left = this.leftOut.get(suggestionId) ?? new Set();
        if (isOut) left.add(profileId);
        else left.delete(profileId);
        this.leftOut.set(suggestionId, left);
        this.render();
    }

    /** @param {string} suggestionId Suggestion that should not be shown again */
    dismissSuggestion(suggestionId) {
        // Forget suggestions that no longer exist
        const existing = findSuggestions(this.operations.list().filter(isCompletionProfile)).map(suggestion => suggestion.id);
        const dismissed = readList(DISMISSED_KEY).filter(id => existing.includes(id));
        accountStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed, suggestionId]));
        this.render();
    }

    /** @param {string[]} profileIds Profiles that should share their connection */
    async shareConnection(profileIds) {
        await this.run(async () => {
            const undo = await this.operations.shareConnection(profileIds);
            this.undoOrganize = { message: t`${profileIds.length} profiles share a connection now.`, undo };
        });
    }

    /**
     * @param {string} baseId Profile that gets the partial one on top
     * @param {string} variantId Profile whose differences become the partial one
     */
    async addVariantAsPartial(baseId, variantId) {
        await this.run(async () => {
            const undo = await this.operations.addVariantAsPartial(baseId, variantId);
            this.undoOrganize = { message: t`The partial profile was added. It is off until you turn it on.`, undo };
        });
    }

    /** Takes back the last change made from a suggestion. */
    async undoLastOrganize() {
        const last = this.undoOrganize;
        if (await this.run(() => last.undo())) {
            this.undoOrganize = null;
            this.render();
        }
    }

    /** Asks a model to sort the suggestions, after the user saw and approved what is sent. */
    async askForAssistance() {
        const suggestions = this.getSuggestions();
        const request = await confirmAssistance(this, suggestions);
        if (!request) return;
        await this.run(async () => {
            const answer = await this.operations.assist.ask(request);
            this.assistance = readAssistAnswer(answer, suggestions, this.getSuggestions().map(suggestion => suggestion.id));
            if (!this.assistance.size) {
                toastr.info(t`The model gave no usable answer. The suggestions stay as they are.`);
            }
        });
    }

    /**
     * Shows the differences between two profiles.
     * @param {string} id Profile to show
     * @param {string} otherId Profile to compare it with
     */
    compareProfiles(id, otherId) {
        this.view(id);
        this.compareId = otherId;
        this.showTab('compare');
    }

    /**
     * Creates or edits a profile that does not write text itself.
     * @param {'decision'|'adaptive'} kind Kind
     * @param {Record<string, any>} [profile] Existing profile
     */
    async editSpecial(kind, profile) {
        const profiles = this.operations.list();
        const draft = kind === 'decision' ? await editDecisionModel(profile) : await editRoute(profiles, this.operations.listDeciders(), profile, { canStack: Boolean(this.operations.stack) });
        if (!draft) return;
        let id;
        if (await this.run(async () => { id = await this.operations.save(draft); })) {
            // It may not fit the connections anymore
            this.routeTest = null;
            this.tab = kind === 'decision' ? 'decision' : 'route';
            this.view(id);
            this.#focus('edit');
            this.#announce(t`"${draft.name}" saved.`);
        }
    }

    /** @param {Record<string, any>} profile Profile whose description is changed */
    async editDescription(profile) {
        const description = await editDescription(profile);
        if (description !== null) await this.run(() => this.operations.describe(profile.id, description));
    }

    /** @param {string} id Profile to copy */
    async duplicate(id) {
        let copyId;
        if (await this.run(async () => { copyId = await this.operations.duplicate(id); })) this.view(copyId);
    }

    /**
     * Deletes a profile, after showing what uses it.
     * @param {Record<string, any>} profile Selected profile, or one that can be deleted without selecting it
     */
    async remove(profile) {
        const isSelected = this.operations.getSelectedId() === profile.id;
        const dependents = findDependents(this.operations, profile.id);
        // The drawer asks by itself before it deletes the selected profile, but does not know what uses it
        if (!isSelected || dependents.length) {
            const text = dependents.length ? t`These use it and have to be changed afterwards.` : t`This can't be undone.`;
            if (!await confirmImpact({ title: t`Delete "${profile.name}"?`, text, dependents, okButton: t`Delete` })) return;
        }
        if (isSelected) this.operations.remove();
        else if (await this.run(() => this.operations.removeById(profile.id))) this.#focus('favorite');
    }

    /** Saves the live setup into the selected profile, after showing which other profiles change with it. */
    async update() {
        const { name, id } = this.getSelected();
        const dependents = findDependents(this.operations, id).filter(({ inherits }) => inherits);
        if (dependents.length && !await confirmImpact({ title: t`Save into "${name}"?`, text: t`These profiles use it, so they change too.`, dependents, okButton: t`Save for all` })) return;
        this.operations.update();
    }

    /**
     * Checks which connections of an adaptive profile can write.
     * @param {string} routeId Adaptive profile
     * @param {boolean} [live=false] Whether to ask the decision model, after the user saw and approved what is sent
     */
    async testRoute(routeId, live = false) {
        await this.run(async () => {
            if (live && !await confirmLiveTest(this.operations, this.operations.list().find(profile => profile.id === routeId))) return;
            this.routeTest = await this.operations.routing.test({ routeId, live });
        });
    }

    /** @param {Record<string, any>} profile Profile that writes the next reply, and only that one */
    async pin(profile) {
        if (await this.run(async () => this.operations.routing.pin(profile.id))) {
            this.#announce(t`"${profile.name}" writes the next reply.`);
        }
    }

    /** Saves profiles into a file. */
    async exportProfiles() {
        const ids = await chooseExport(this.operations.list(), this.viewedId);
        if (!ids) return;
        await this.run(async () => download(JSON.stringify(this.operations.exportProfiles(ids), null, 4), 'connection-profiles.json', 'application/json'));
    }

    /** Adds the profiles of a file that the user chooses. */
    importProfiles() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.addEventListener('change', async () => {
            const [file] = input.files;
            if (!file) return;
            /** @type {Awaited<ReturnType<import('./operations.js').ProfileOperations['importProfiles']>>} */
            let result;
            const succeeded = await this.run(async () => {
                let data;
                try {
                    data = JSON.parse(await getFileText(file));
                } catch {
                    throw new Error(t`This file is not valid JSON.`);
                }
                result = await this.operations.importProfiles(data);
            });
            if (!succeeded) return;
            toastr.success(t`Imported profiles: ${result.profiles.length}. Keys are not part of a file, so choose them again.`);
            if (result.issues.length) toastr.warning(t`Some have to be repaired: ${result.issues.map(issue => issue.profile).join(', ')}`);
            if (result.profiles.length) this.view(result.profiles[0].id);
        });
        input.click();
    }

    /** Closes the window and opens the panel with all generation settings. */
    async openAllSettings() {
        await this.#popup.completeCancelled();
        const drawerIcon = document.getElementById('leftNavDrawerIcon');
        if (drawerIcon.classList.contains('closedIcon')) drawerIcon.click();
    }

    /** @param {string} message Message for screen readers */
    #announce(message) {
        const status = this.#root?.querySelector('.cpm-status');
        if (status) status.textContent = message;
    }
}

/**
 * @param {string} key Key in the account storage
 * @returns {string[]} Saved list of ids
 */
function readList(key) {
    try {
        const list = JSON.parse(accountStorage.getItem(key) ?? '[]');
        return Array.isArray(list) ? list.filter(id => typeof id === 'string') : [];
    } catch {
        return [];
    }
}
