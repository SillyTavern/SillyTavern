import { getDecisionSettings } from '../../decision-models/settings.js';
import { extension_settings } from '../../../extensions.js';
import { groups } from '../../../group-chats.js';
import { t } from '../../../i18n.js';

/**
 * @typedef {object} Dependent Something that uses a profile
 * @property {string} icon Font Awesome icon
 * @property {string} name Name
 * @property {string} role What it uses the profile for
 * @property {string} [profileId] Set if it is a profile
 * @property {boolean} [inherits] Whether changes to the used profile change this profile too
 */

/**
 * @param {any} value Settings
 * @param {string} id Profile id
 * @returns {boolean} Whether the id is somewhere in what would be saved
 */
const mentions = (value, id) => Boolean(JSON.stringify(value)?.includes(JSON.stringify(id)));

/**
 * Finds everything that refers to a profile by its id. Scripts and Quick Replies use names, so they cannot be found.
 * @param {import('./operations.js').ProfileOperations} operations What the manager can do with profiles
 * @param {string} id Profile id
 * @returns {Dependent[]} Profiles first, then settings of the app, then extensions
 */
export function findDependents(operations, id) {
    const others = operations.list().filter(profile => profile.id !== id);
    /** @type {Dependent[]} */
    const found = [];

    for (const profile of others) {
        const places = operations.resolve && (profile.stack?.length || profile.connectionProfileId) ? findPlaces(operations.resolve(profile.id).entries, id) : [];
        if (places.length) {
            const active = places.reduce((sum, entry) => sum + entry.active, 0);
            const role = places.some(entry => entry.kind === 'connection') ? t`Uses its connection` : t`Has it in its stack. ${active} of its settings are in effect there.`;
            found.push({ icon: 'fa-link', name: profile.name, profileId: profile.id, inherits: true, role });
        }
        const roles = [
            profile.candidates?.some(candidate => candidate?.profileId === id) && t`Can choose it`,
            profile.fallbackProfileId === id && t`Uses it without a decision`,
            profile['decision-profile'] === id && t`Selects it as decision model`,
            profile.decisionProfileId === id && t`Lets it decide`,
        ].filter(Boolean);
        if (roles.length) found.push({ icon: 'fa-wand-magic-sparkles', name: profile.name, profileId: profile.id, role: roles.join('. ') });
    }

    const { profileId, worldInfo, routing } = getDecisionSettings();
    const settings = [
        [profileId === id, t`Default decision profile`],
        [worldInfo.profileId === id, t`World Info conditions`],
        [routing.profileId === id, t`All chats`],
        ...Object.entries(routing.characters).map(([avatar, value]) => [value === id, t`Character: ${avatar.replace(/\.[^.]*$/, '')}`]),
        ...Object.entries(routing.groups).map(([groupId, value]) => [value === id, t`Group: ${groups.find(group => group.id === groupId)?.name ?? groupId}`]),
        ...groups.map(group => [group.decision_profile === id, t`Speakers of the group ${group.name}`]),
    ];
    found.push(...settings.filter(([isUsed]) => isUsed).map(([, name]) => ({ icon: 'fa-gear', name: String(name), role: '' })));

    const extensions = Object.keys(extension_settings).filter(name => name !== 'connectionManager' && mentions(extension_settings[name], id));
    found.push(...extensions.map(name => ({ icon: 'fa-cubes', name, role: t`Extension` })));
    return found;
}

/**
 * @param {import('./operations.js').StackEntry[]} entries Entries
 * @param {string} id Profile id
 * @returns {import('./operations.js').StackEntry[]} Places where the profile is used
 */
function findPlaces(entries, id) {
    return entries.flatMap(entry => [...(['connection', 'stacked', 'option'].includes(entry.kind) && entry.profileId === id ? [entry] : []), ...findPlaces(entry.children, id)]);
}
