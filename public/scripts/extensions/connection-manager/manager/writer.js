import { chat, getOverswipeBehavior, isMessageSwipeable, isSwipingAllowed, swipe } from '../../../../script.js';
import { registerAction } from '../../../actions.js';
import { getProfileMode } from '../../../connection-profiles/composition.js';
import { OVERSWIPE_BEHAVIOR, SWIPE_DIRECTION } from '../../../constants.js';
import { t } from '../../../i18n.js';
import { Popup, POPUP_TYPE } from '../../../popup.js';
import { create } from './dom.js';
import { createProfileIcon, getPresentation, getSubtitle } from './library.js';
import { isPartlyUsed } from './operations.js';

/** Who wrote a reply, and writing the next swipe with another connection. */

const ACTION_ID = 'connection-profiles:swipe-with';

/** @type {import('../../../actions.js').ActionRegistration|null} */
let registration = null;

/**
 * @param {string} reason Saved reason
 * @returns {string} Text for people
 */
function describeReason(reason) {
    switch (reason) {
        case 'decision': return t`Chosen by the decision model`;
        case 'only_option': return t`The only connection that could write`;
        case 'fallback': return t`Used without a decision`;
        case 'pin': return t`Chosen by you`;
        case 'kept': return t`Kept from an earlier swipe`;
        default: return '';
    }
}

/**
 * Tells which connection wrote a swipe. Only says what was saved with it.
 * @param {{api?: string, model?: string, route?: {name?: string, reason?: string}}|undefined} extra Data saved with the swipe
 * @returns {{name: string, details: string}} Writer. Older swipes have no profile, and then the model is the name.
 */
export function describeWriter(extra) {
    const { api, model, route } = extra ?? {};
    const name = route?.name || model || api || t`Unknown`;
    const details = [route?.name && (model || api), describeReason(route?.reason)].filter(Boolean).join(' · ');
    return { name, details };
}

/**
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 * @returns {Record<string, any>[]} Profiles that can write a reply without being selected
 */
export function listWriters(operations) {
    return operations.list().filter(profile => getPresentation(profile) === 'completion' && getProfileMode(profile) === 'cc' && !isPartlyUsed(operations, profile)).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Shows who wrote the swipes of a message, and lets the user choose who writes the next one.
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 * @param {number} messageId Message
 * @returns {Promise<string|null>} Profile id, or null if it was canceled
 */
async function chooseWriter(operations, messageId) {
    const message = chat[messageId];
    const swipes = message.swipes?.length ? message.swipes : [message.mes];
    const current = message.swipe_id ?? 0;
    const writers = listWriters(operations);
    /** @type {string|null} */
    let chosen = null;
    /** @type {Popup} */
    let popup = null;

    const content = create('div', { class: 'cpm-dialog' }, [
        create('h3', { text: t`Swipe with another connection` }),
        create('details', { open: swipes.length <= 3 }, [
            create('summary', { text: t`Swipes so far: ${swipes.length}` }),
            create('ol', { class: 'cpm-swipes' }, swipes.map((_, index) => {
                const { name, details } = describeWriter(index === current ? message.extra : message.swipe_info?.[index]?.extra);
                return create('li', index === current ? { 'aria-current': 'true' } : {}, [create('strong', { text: name }), details && create('small', { text: ` ${details}` })]);
            })),
        ]),
        create('p', { text: t`Only the new swipe is written by it. The selected connection and its settings stay as they are.` }),
        writers.length
            ? create('div', { class: 'cpm-card' }, writers.map(profile => create('button', {
                type: 'button', class: 'cpm-row interactable',
                on: { click: () => { chosen = profile.id; void popup.completeAffirmative(); } },
            }, [
                createProfileIcon(profile),
                create('span', { class: 'cpm-row-text' }, [
                    create('span', { class: 'cpm-row-name', text: profile.name }),
                    create('small', { text: [getSubtitle(profile), profile.description].filter(Boolean).join(' · ') }),
                ]),
            ])))
            : create('p', { class: 'cpm-empty', text: t`There is no Chat Completion profile yet. Only these can write a single reply.` }),
    ]);
    popup = new Popup(content, POPUP_TYPE.TEXT, '', { okButton: false, cancelButton: true, leftAlign: true, allowVerticalScrolling: true });
    await popup.show();
    return chosen;
}

/**
 * Writes one new swipe with a chosen connection.
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 * @param {number} messageId Message
 */
async function swipeWith(operations, messageId) {
    const canSwipe = () => isSwipingAllowed() && isMessageSwipeable(messageId) && getOverswipeBehavior(messageId) === OVERSWIPE_BEHAVIOR.REGENERATE;
    if (!canSwipe()) {
        toastr.info(t`A new swipe can't be written for this message right now.`);
        return;
    }
    const message = chat[messageId];
    const profileId = await chooseWriter(operations, messageId);
    if (!profileId) return;
    // The chat can change while the window is open
    if (chat[messageId] !== message || !canSwipe()) {
        toastr.info(t`The chat has changed. Nothing was written.`);
        return;
    }
    const { routing } = operations;
    const earlier = routing.getPinned();
    try {
        routing.pin(profileId);
        await swipe(null, SWIPE_DIRECTION.RIGHT, { message, forceMesId: messageId, forceSwipeId: message.swipes.length });
    } catch (error) {
        console.error('Could not swipe with another connection', error);
        toastr.error(error.message, t`This connection can't write the swipe`);
    } finally {
        // Nothing that was chosen for this swipe may reach a later reply, and an earlier choice is for the next reply
        if (routing.getPinned() === profileId || earlier) restorePin(routing, earlier);
    }
}

/**
 * @param {import('./operations.js').RouteOperations} routing Routing
 * @param {string} profileId Profile chosen earlier, or empty
 */
function restorePin(routing, profileId) {
    try {
        routing.pin(profileId);
    } catch {
        routing.pin('');
    }
}

/**
 * Adds the action to the messages. Replaces an earlier one.
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 */
export function addSwipeWith(operations) {
    registration?.unregister();
    registration = operations.routing ? registerAction(ACTION_ID, {
        place: 'message',
        label: t`Swipe with another connection`,
        icon: 'fa-shuffle',
        run: ({ messageId }) => swipeWith(operations, messageId),
    }) : null;
}
