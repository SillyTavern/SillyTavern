import { findCycle } from '../../../connection-profiles/composition.js';
import { getProfileKind, PROFILE_KINDS } from '../../../connection-profiles/model.js';
import { t } from '../../../i18n.js';
import { Popup, POPUP_TYPE } from '../../../popup.js';
import { create } from './dom.js';
import { createProfileIcon, getPresentation, getSubtitle } from './library.js';

/**
 * @param {Record<string, any>[]} profiles All profiles
 * @param {string} profileId Profile that would get the other one on top
 * @param {Record<string, any>} other Other profile
 * @returns {boolean} Whether that is possible
 */
export function canStackOn(profiles, profileId, other) {
    const kind = getProfileKind(other);
    return (kind === PROFILE_KINDS.COMPLETION || kind === PROFILE_KINDS.ADAPTIVE) && !findCycle(profiles, profileId, other.id, 'stack');
}

/**
 * Shows lists of profiles and waits for a click on one of them.
 * @param {object} options Options
 * @param {string} options.title Title
 * @param {string} options.text What happens with the chosen profile
 * @param {Record<string, any>[]} options.profiles Profiles to show first
 * @param {Record<string, any>[]} [options.more] Profiles that are less likely
 * @param {string} options.empty Text without any profile to show first
 * @param {Node|false} [options.control] Something to choose in addition
 * @returns {Promise<string|null>} Profile id, or null if it was canceled
 */
async function chooseFromList({ title, text, profiles, more = [], empty, control }) {
    /** @type {string|null} */
    let chosen = null;
    /** @type {Popup} */
    let popup = null;
    const renderList = (list) => create('div', { class: 'cpm-card' }, list.map(profile => create('button', {
        type: 'button', class: 'cpm-row interactable',
        on: { click: () => { chosen = profile.id; void popup.completeAffirmative(); } },
    }, [
        createProfileIcon(profile),
        create('span', { class: 'cpm-row-text' }, [
            create('span', { class: 'cpm-row-name', text: profile.name }),
            create('small', { text: [getSubtitle(profile), profile.description].filter(Boolean).join(' · ') }),
        ]),
    ])));
    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: title }),
        create('p', { text }),
        control,
        profiles.length ? renderList(profiles) : create('p', { class: 'cpm-empty', text: empty }),
        more.length > 0 && create('details', {}, [create('summary', { text: t`More profiles: ${more.length}` }), renderList(more)]),
    ]);
    popup = new Popup(content, POPUP_TYPE.TEXT, '', { okButton: false, cancelButton: true, leftAlign: true, allowVerticalScrolling: true });
    await popup.show();
    return chosen;
}

/**
 * Lets the user choose what goes on top of a profile.
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 * @param {Record<string, any>} profile Profile that gets something on top
 * @returns {Promise<{id: string, isForNow: boolean}|null>} Chosen profile, or null if it was canceled
 */
export async function chooseForStack(operations, profile) {
    const all = operations.list();
    const possible = all.filter(other => canStackOn(all, profile.id, other)).sort((a, b) => a.name.localeCompare(b.name));
    const isOffered = ({ onlyFor }) => !onlyFor?.length || onlyFor.includes(profile.id);
    // A profile with a connection would replace the one below it, which is rarely what is wanted
    const isLikely = (other) => isOffered(other) && getPresentation(other) !== 'completion';
    const canBeForNow = Boolean(operations.stackForNow) && operations.getSelectedId() === profile.id;

    const box = create('input', { type: 'checkbox' });
    box.checked = !operations.stack;
    const id = await chooseFromList({
        title: t`Put a profile on top of "${profile.name}"`,
        text: t`Only the settings it has are changed. It stays a profile of its own: later changes to it arrive here too.`,
        profiles: possible.filter(isLikely),
        more: possible.filter(other => !isLikely(other)),
        empty: t`There is no partial profile yet. Change something in the live setup, then save it as a partial profile.`,
        control: canBeForNow && Boolean(operations.stack) && create('label', { class: 'checkbox_label' }, [box, create('span', { text: t`Only for now, without saving it in "${profile.name}"` })]),
    });
    return id ? { id, isForNow: canBeForNow && box.checked } : null;
}

/**
 * Lets the user choose whose connection a profile uses.
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 * @param {Record<string, any>} profile Profile that gets the connection
 * @returns {Promise<string|null>} Profile id, or null if it was canceled
 */
export function chooseConnection(operations, profile) {
    const all = operations.list();
    return chooseFromList({
        title: t`Use the connection of another profile`,
        text: t`The server and key of "${profile.name}" are replaced, and later changes to the other profile arrive here too. Its preset stays, and its model too if both use the same API.`,
        profiles: all.filter(other => getPresentation(other) === 'completion' && !findCycle(all, profile.id, other.id, 'connection')).sort((a, b) => a.name.localeCompare(b.name)),
        empty: t`There is no other profile with a connection.`,
    });
}
