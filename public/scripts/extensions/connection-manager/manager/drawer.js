import { event_types, eventSource } from '../../../../script.js';
import { isCompletionProfile } from '../../../connection-profiles/model.js';
import { debounce_timeout } from '../../../constants.js';
import { t } from '../../../i18n.js';
import { debounce } from '../../../utils.js';
import { canStackOn } from './dialogs.js';
import { button, create, dropdown, icon, redraw } from './dom.js';
import { getLiveChanges, matchesSearch } from './fields.js';
import { getFieldLabel, summarizeValues } from './format.js';
import { createProfileIcon, getPresentation, getSubtitle, PRESENTATION_ICONS } from './library.js';
import { getLoadedSetup, getManualChanges, readLiveSetup, undoManualChanges } from './live.js';
import { ConnectionProfileManager, readFavorites, REFRESH_EVENTS } from './manager.js';
import { drawerOperations, isPartlyUsed } from './operations.js';
import { getScopeNames } from './special.js';
import { describeIssues, getChoiceList, getEntryName } from './stack.js';
import { addSwipeWith } from './writer.js';

/** With fewer profiles than this, all of them are visible anyway */
const SEARCH_FROM = 10;

/**
 * Shows the profile in use and all others in the API drawer. Everything that needs more room is in the manager.
 * Mounting it again replaces the earlier one.
 * @param {import('./operations.js').ProfileOperations} [operations] What can be done with profiles
 * @returns {ConnectionProfileManager} The manager
 */
export function mountProfileManager(operations = drawerOperations) {
    const manager = new ConnectionProfileManager(operations);
    const region = create('div', { id: 'connection_profile_quick', class: 'cpm-quick' });
    document.getElementById('connection_profile_quick')?.remove();
    document.getElementById('connection_profile_details_content').before(region);

    const drawer = new ProfileDrawer(manager, region);
    const updateSoon = debounce(() => drawer.update(), debounce_timeout.standard);
    // Each chat, character and group can have its own adaptive profile
    [...REFRESH_EVENTS, event_types.CHAT_CHANGED].forEach(event => eventSource.on(event, updateSoon));
    // A profile chosen for one reply is used up by it. Reading the whole setup for every reply would be too much.
    [event_types.MESSAGE_RECEIVED, event_types.GENERATION_ENDED].forEach(event => eventSource.on(event, () => {
        if (region.querySelector('[data-key="unpin"]')) updateSoon();
    }));
    addSwipeWith(operations);
    void drawer.update();
    return manager;
}

class ProfileDrawer {
    /** @type {ConnectionProfileManager} */
    #manager;
    /** @type {HTMLElement} */
    #region;
    /** @type {import('./live.js').LiveSetup|null} Setup in use */
    #live = null;
    /** @type {string} Search text */
    #query = '';
    /** @type {{id: string|null}|null} Choice that is being loaded */
    #pending = null;
    /** Number of the last reading of the live setup, so an older one cannot overwrite a newer one */
    #revision = 0;

    /**
     * @param {ConnectionProfileManager} manager The manager
     * @param {HTMLElement} region Where to draw
     */
    constructor(manager, region) {
        this.#manager = manager;
        this.#region = region;
    }

    get #operations() {
        return this.#manager.operations;
    }

    /** Reads the live setup again and draws everything. */
    async update() {
        const revision = ++this.#revision;
        const live = await readLiveSetup();
        if (revision !== this.#revision) return;
        this.#live = live;
        this.#draw();
    }

    #draw() {
        if (!this.#live) return;
        const selected = this.#manager.getSelected();
        const stacked = selected ? this.#getStacked(selected) : [];
        redraw(this.#region, [
            create('section', { class: 'cpm-hero cpm-quick-card', 'aria-label': t`Profile in use` }, [
                this.#renderCurrent(selected),
                ...this.#renderStacked(selected, stacked),
                selected && this.#renderChanges(selected),
                ...this.#renderWriter(),
            ]),
            ...this.#renderProfiles(selected, stacked),
        ]);
    }

    /**
     * @param {() => any} action Action that changes something
     */
    async #run(action) {
        try {
            await action();
        } catch (error) {
            toastr.error(error.message, t`Connection Profiles`);
        }
        await this.update();
    }

    /**
     * Loads a profile. Another choice replaces one that is still loading, for example when a server does not answer.
     * @param {string|null} id Profile, or null for none
     */
    async #use(id) {
        const choice = this.#pending = { id };
        this.#draw();
        await this.#run(async () => {
            try {
                await this.#operations.use(id);
            } catch (error) {
                if (this.#pending === choice) throw error;
            } finally {
                if (this.#pending === choice) this.#pending = null;
            }
        });
    }

    /**
     * @param {Record<string, any>|undefined} selected Profile in use
     * @returns {HTMLElement} What is in use, and whether it is connected
     */
    #renderCurrent(selected) {
        const { values, mainApi, status } = this.#live;
        const isConnected = status !== 'no_connection';
        return create('div', { class: 'cpm-hero-top' }, [
            selected ? createProfileIcon(selected) : create('span', { class: 'cpm-icon', 'aria-hidden': 'true' }, [icon(PRESENTATION_ICONS.completion)]),
            create('div', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-quick-name', text: selected?.name ?? t`No profile`, title: selected?.description }),
                create('small', { text: [values.model || t`No model selected`, values.api ?? mainApi].join(' · ') }),
            ]),
            create('span', { class: `cpm-chip ${isConnected ? 'cpm-chip-good' : ''}`, text: isConnected ? t`Connected` : t`Not connected` }),
            selected && button({ key: 'use-none', icon: 'fa-xmark', title: t`Deselect profile`, onClick: () => this.#use(null) }),
        ]);
    }

    /**
     * @param {Record<string, any>} selected Profile in use
     * @returns {import('./operations.js').StackEntry[]} What is on top of it, the highest one first
     */
    #getStacked(selected) {
        const { entries } = this.#operations.resolve?.(selected.id) ?? { entries: [] };
        return entries.flatMap(entry => entry.kind === 'profile' ? entry.children : entry).filter(entry => entry.kind === 'stacked').reverse();
    }

    /**
     * @param {Record<string, any>|undefined} selected Profile in use
     * @param {import('./operations.js').StackEntry[]} stacked What is on top of it
     * @returns {(Node|false)[]} A switch for each profile on top
     */
    #renderStacked(selected, stacked) {
        const { setEnabled, setChoice } = this.#operations;
        if (!stacked.length) return [];
        const pills = stacked.map(entry => {
            const { path, choice } = entry;
            const name = getEntryName(entry);
            const isOn = entry.status !== 'disabled';
            const choices = choice ? getChoiceList(choice) : [];
            return [
                create('button', {
                    type: 'button', role: 'switch', 'data-key': path, 'aria-checked': String(isOn), disabled: !setEnabled,
                    class: `cpm-pill ${entry.status === 'overridden' ? 'cpm-pill-overridden' : ''}`,
                    title: describeIssues(entry) || summarizeValues(entry.values) || undefined,
                    on: { click: () => this.#run(() => setEnabled(path, !isOn)) },
                }, [icon(PRESENTATION_ICONS[choice ? 'adaptive' : 'partial']), create('span', { text: name })]),
                choice && isOn && setChoice && dropdown({
                    key: `choice:${path}`, label: name,
                    value: choices.find(x => x.isChosen)?.id ?? '',
                    choices: choices.map(x => ({ value: x.id, label: x.name })),
                    onChange: (id) => this.#run(() => setChoice(path, id)),
                }),
            ];
        });
        const overridden = stacked.filter(entry => entry.status === 'overridden').map(getEntryName);
        return [
            create('div', { class: 'cpm-quick-row', role: 'group', 'aria-label': t`Stack` }, pills.flat()),
            overridden.length > 0 && create('small', { text: t`Overridden: ${overridden.join(', ')}` }),
            isPartlyUsed(this.#operations, selected) && create('small', { text: t`Stacked profiles are saved but not loaded in this version.` }),
        ];
    }

    /**
     * @param {Record<string, any>} selected Profile in use
     * @returns {HTMLElement|false} What was changed since loading, with the ways to keep it or take it back
     */
    #renderChanges(selected) {
        const loaded = getLoadedSetup(this.#operations);
        const changes = getManualChanges(loaded, this.#live);
        if (!changes.length) return false;
        // Only these are part of the profile itself. Others, like the temperature, belong to a settings preset or a partial profile.
        const savable = getLiveChanges(loaded, this.#live.values).length;
        return create('div', { class: 'cpm-quick-row' }, [
            create('span', { class: 'cpm-row-text cpm-quick-changes' }, [
                create('small', { class: 'cpm-changed', text: t`Changed: ${changes.map(({ key }) => getFieldLabel(key)).join(', ')}` }),
            ]),
            savable > 0 && button({ key: 'save', icon: 'fa-save', text: t`Save`, title: t`Save the current settings into "${selected.name}"`, onClick: () => this.#manager.update() }),
            savable < changes.length && this.#operations.savePartial && button({
                key: 'make-partial', icon: PRESENTATION_ICONS.partial, text: t`Save as partial profile`, title: t`Save selected settings to apply on top of other profiles`,
                onClick: () => this.#run(() => this.#manager.editPartial()),
            }),
            button({ key: 'undo', icon: 'fa-rotate-left', text: t`Undo`, title: t`Revert the changes`, onClick: () => this.#run(() => undoManualChanges(this.#operations)) }),
        ]);
    }

    /** @returns {(Node|false)[]} Who writes replies, if it is not the selected connection */
    #renderWriter() {
        const { routing, list } = this.#operations;
        if (!routing) return [];
        const getName = id => list().find(profile => profile.id === id)?.name;
        const pinned = getName(routing.getPinned());
        const active = routing.getActive();
        const adaptive = active && getName(active.profileId);
        return [
            Boolean(pinned) && create('div', { class: 'cpm-quick-row' }, [
                create('span', { class: 'cpm-row-text' }, [create('span', { class: 'cpm-row-name', text: t`Next reply: ${pinned}` })]),
                button({ key: 'unpin', icon: 'fa-xmark', title: t`Cancel the profile for the next reply`, onClick: () => this.#run(() => routing.pin('')) }),
            ]),
            Boolean(adaptive) && create('div', { class: 'cpm-quick-row' }, [
                create('span', { class: 'cpm-row-text' }, [
                    create('span', { class: 'cpm-row-name', text: t`${adaptive} chooses the profile for each reply` }),
                    create('small', { text: getScopeNames()[active.scope] }),
                ]),
            ]),
        ];
    }

    /**
     * @param {Record<string, any>|undefined} selected Profile in use
     * @param {import('./operations.js').StackEntry[]} stacked What is on top of it
     * @returns {(Node|false)[]} All profiles that can be used with one click
     */
    #renderProfiles(selected, stacked) {
        const favorites = readFavorites();
        const onTop = stacked.map(entry => entry.profileId);
        const profiles = this.#operations.list().filter(isCompletionProfile);
        const found = profiles
            .filter(profile => matchesSearch(profile, this.#query))
            .sort((a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)) || a.name.localeCompare(b.name));
        const isPartial = (profile) => getPresentation(profile) === 'partial';
        const main = found.filter(profile => !isPartial(profile));
        // Searching still finds the ones that are only for other profiles
        const isOffered = ({ id, onlyFor }) => !selected || id === selected.id || !onlyFor?.length || onlyFor.includes(selected.id) || Boolean(this.#query);
        const partial = found.filter(profile => isPartial(profile) && !onTop.includes(profile.id) && isOffered(profile));

        const hasSearch = profiles.length >= SEARCH_FROM;
        const search = hasSearch && create('input', {
            type: 'search', class: 'text_pole margin0', 'data-key': 'search', placeholder: t`Search profiles...`, 'aria-label': t`Search profiles`,
            on: { input: () => { this.#query = search.value; this.#draw(); } },
        });
        if (search) search.value = this.#query;
        else this.#query = '';

        return [
            create('div', { class: 'cpm-quick-head' }, [
                create('h4', { class: 'cpm-group-title', text: t`Profiles` }),
                button({ key: 'create', icon: 'fa-plus', text: t`Save as new`, title: t`Save the current setup as a new profile`, class: profiles.length ? '' : 'menu_button_default', onClick: () => this.#operations.create() }),
                button({ key: 'manage', icon: 'fa-layer-group', text: t`Manage profiles`, onClick: () => this.#run(() => this.#manager.open()) }),
            ]),
            search,
            create('div', { class: 'cpm-tiles', 'data-scroll': 'profiles' }, [
                ...main.map(profile => this.#renderTile(profile, selected, favorites)),
                !found.length && create('p', { class: 'cpm-empty', text: profiles.length ? t`No matching profiles.` : t`No profiles saved.` }),
            ]),
            // A list of its own, so that many profiles do not push them out of sight
            partial.length > 0 && create('h4', { class: 'cpm-group-title', text: t`Partial profiles` }),
            partial.length > 0 && create('div', { class: 'cpm-tiles cpm-tiles-partial', 'data-scroll': 'partial' }, partial.map(profile => this.#renderTile(profile, selected, favorites))),
        ];
    }

    /**
     * @param {Record<string, any>} profile Profile
     * @param {Record<string, any>|undefined} selected Profile in use
     * @param {Set<string>} favorites Ids of favorite profiles
     * @returns {HTMLElement} Button that uses the profile
     */
    #renderTile(profile, selected, favorites) {
        const { stackForNow, list } = this.#operations;
        const isSelected = profile.id === selected?.id;
        const goesOnTop = Boolean(stackForNow && selected && !isSelected && getPresentation(profile) === 'partial' && canStackOn(list(), selected.id, profile));
        const isPending = this.#pending?.id === profile.id;
        return create('button', {
            type: 'button', class: 'cpm-row interactable', 'data-key': `profile:${profile.id}`,
            'aria-current': isSelected ? 'true' : undefined, 'aria-busy': isPending ? 'true' : undefined,
            title: [profile.description, goesOnTop && t`Add to the stack of "${selected.name}" without saving`].filter(Boolean).join('\n') || undefined,
            on: { click: () => goesOnTop ? this.#run(() => stackForNow(profile.id)) : this.#use(profile.id) },
        }, [
            createProfileIcon(profile),
            create('span', { class: 'cpm-row-text' }, [
                create('span', { class: 'cpm-row-name', text: profile.name }),
                create('small', { text: getSubtitle(profile) }),
            ]),
            isPending ? icon('fa-spinner', 'fa-spin')
                : isSelected ? create('span', { class: 'cpm-dot', title: t`In use`, role: 'img', 'aria-label': t`In use` })
                    : favorites.has(profile.id) && icon('fa-star', 'cpm-favorite'),
        ]);
    }
}
