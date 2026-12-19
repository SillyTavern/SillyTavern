import { name1 } from '../../../script.js';
import { getRecentMessages } from './chat-state.js';
import { evaluateDecisions } from './service.js';
import { shorten } from './state.js';

const SPEAKER_MESSAGES = 12;
const DESCRIPTION_LENGTH = 400;
/** Not the name of a file, so it can never be the avatar of a character */
const USER_TURN = '/user';

/**
 * @typedef {object} SpeakerCandidate
 * @property {string} avatar Avatar file, which identifies the character
 * @property {string} name Name
 * @property {string} personality Personality summary of the card
 * @property {string} description Description of the card
 */

/**
 * @typedef {object} SpeakerDecision
 * @property {'speaker'|'user_turn'|'unresolved'|'cancelled'} status `speaker` if a character was chosen
 * @property {string|null} avatar The chosen character, always one of the candidates
 * @property {string} [message] Why there is no choice
 */

/**
 * Fills in only the names. Other macros of a card can change variables, and must not run for characters that may not even reply.
 * @param {string} text Text of a card
 * @param {string} characterName Name of the character
 * @returns {string} Text
 */
function fillNames(text, characterName) {
    return text.replace(/{{char}}/gi, () => characterName).replace(/{{user}}/gi, () => name1);
}

/**
 * Lets the decision model choose which character replies next. It cannot choose anyone who is not a candidate.
 * @param {object} request What to choose from
 * @param {SpeakerCandidate[]} request.candidates Characters that may reply
 * @param {boolean} request.canEnd Whether it can also be the turn of the user
 * @param {string} [request.pendingInput] Message of the user that is not in the chat yet
 * @param {string} [request.profileId] Connection to ask
 * @param {AbortSignal} [request.signal] Signal to cancel
 * @returns {Promise<SpeakerDecision>} Choice
 */
export async function decideNextSpeaker({ candidates, canEnd, pendingInput, profileId, signal }) {
    if (candidates.length === 0) return { status: canEnd ? 'user_turn' : 'unresolved', avatar: null };
    if (candidates.length === 1 && !canEnd) return { status: 'speaker', avatar: candidates[0].avatar };

    const options = candidates.map(x => ({
        id: x.avatar,
        label: x.name,
        description: shorten(fillNames([x.personality, x.description].map(text => text?.trim()).filter(Boolean).join('\n'), x.name), DESCRIPTION_LENGTH),
    }));
    if (canEnd) {
        options.push({ id: USER_TURN, label: 'Nobody', description: `The scene now waits for ${name1}: they were asked, addressed or should act next, or nobody has something to add.` });
    }

    const result = await evaluateDecisions({
        profileId,
        state: { messages: getRecentMessages(SPEAKER_MESSAGES, { pendingInput }) },
        questions: {
            speaker: {
                type: 'choice',
                instruction: 'Who replies next in this group scene? Choose the character who was addressed, or who has the best reason to react to the latest message.',
                options,
            },
        },
        signal,
        consumer: 'groups',
    });
    if (result.status === 'cancelled') return { status: 'cancelled', avatar: null };
    const answer = result.answers.speaker;
    if (answer.status !== 'ok') return { status: 'unresolved', avatar: null, message: result.error?.message };
    return answer.value === USER_TURN ? { status: 'user_turn', avatar: null } : { status: 'speaker', avatar: String(answer.value) };
}
