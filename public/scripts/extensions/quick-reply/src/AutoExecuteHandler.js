import { eventSource, event_types, getCurrentChatId, name2, substituteParams } from '../../../../script.js';
import { getMessagesForGeneration, getRecentMessages } from '../../decision-models/chat-state.js';
import { evaluateDecisions } from '../../decision-models/service.js';
import { isDecisionModelsEnabled } from '../../decision-models/settings.js';
import { t } from '../../../i18n.js';
import { warn } from '../index.js';
import { QuickReply } from './QuickReply.js';
import { QuickReplySettings } from './QuickReplySettings.js';

/** How many messages a condition is checked against */
const CONDITION_MESSAGES = 8;
/**
 * Put before each condition. Without it, models still see an event of an earlier message as happening, and the quick reply runs again and again.
 * Compared with real models: naming only the latest message makes them miss what is still the case, such as the time of day.
 */
const CONDITION_INSTRUCTION = 'Is this met as of `latestMessage`? What is still the case since `earlierMessages` counts, such as the place, the time of day or who has something. '
    + 'An event counts only if it happens in `latestMessage`, not if it already happened before.';

export class AutoExecuteHandler {
    /** @type {QuickReplySettings} */ settings;

    /** @type {Boolean[]}*/ preventAutoExecuteStack = [];


    constructor(/** @type {QuickReplySettings} */settings) {
        this.settings = settings;
    }


    checkExecute() {
        return this.settings.isEnabled && !this.preventAutoExecuteStack.slice(-1)[0];
    }


    /**
     * Leaves out the quick replies whose condition is not met. All conditions of one event are checked together, before the first one runs.
     * Without a condition, nothing is asked.
     * @param {QuickReply[]} qrList Quick replies of one event
     * @param {() => import('../../decision-models/chat-state.js').StateMessage[]} getMessages Gets the messages to check
     * @returns {Promise<QuickReply[]>} Quick replies to execute
     */
    async filterByCondition(qrList, getMessages) {
        const conditional = qrList.filter(qr => qr.condition?.trim());
        if (conditional.length === 0) return qrList;
        if (!isDecisionModelsEnabled()) {
            // Running them without the check could do more than the user wants.
            warn('Decision Models is switched off. Quick replies with a condition are not executed.');
            return qrList.filter(qr => !conditional.includes(qr));
        }

        const chatId = getCurrentChatId();
        const messages = getMessages();
        const controller = new AbortController();
        const onStop = () => controller.abort();
        eventSource.on(event_types.GENERATION_STOPPED, onStop);
        let result;
        try {
            result = await evaluateDecisions({
                state: { earlierMessages: messages.slice(0, -1), latestMessage: messages.at(-1) ?? null, ...(name2 ? { character: name2 } : {}) },
                questions: Object.fromEntries(conditional.map((qr, index) => [String(index), { type: 'boolean', instruction: `${CONDITION_INSTRUCTION} ${substituteParams(qr.condition)}` }])),
                signal: controller.signal,
                consumer: 'quick-reply',
            });
        } catch (ex) {
            warn(ex);
            toastr.warning(ex.message, t`Quick Replies with a condition were not executed`);
            return qrList.filter(qr => !conditional.includes(qr));
        } finally {
            eventSource.removeListener(event_types.GENERATION_STOPPED, onStop);
        }

        if (getCurrentChatId() !== chatId) {
            warn('The chat was changed while conditions were checked. They are not executed.');
            return qrList.filter(qr => !conditional.includes(qr));
        }
        // No answer is not a "no". It is shown, so that it does not look like a condition that is not met.
        const unchecked = conditional.filter((_, index) => result.answers[index].status !== 'ok');
        if (unchecked.length > 0 && result.status !== 'cancelled') {
            toastr.warning(result.error?.message ?? '', t`Condition could not be checked: ${unchecked.map(qr => qr.label).join(', ')}`);
        }
        const met = new Set(conditional.filter((_, index) => result.answers[index].status === 'ok' && result.answers[index].value === true));
        return qrList.filter(qr => !conditional.includes(qr) || met.has(qr));
    }


    async performAutoExecute(/** @type {QuickReply[]} */qrList, getMessages = () => getRecentMessages(CONDITION_MESSAGES)) {
        for (const qr of await this.filterByCondition(qrList, getMessages)) {
            this.preventAutoExecuteStack.push(qr.preventAutoExecute);
            try {
                await qr.execute({ isAutoExecute: true });
            } catch (ex) {
                warn(ex);
            } finally {
                this.preventAutoExecuteStack.pop();
            }
        }
    }


    getCommands(eventName) {
        const getFromConfig = (config) => {
            // This safely handles cases where a link exists but the set hasn't been loaded (link.set is null)
            return config?.setList?.map(link => link.set ? link.set.qrList.filter(qr => qr[eventName]) : [])?.flat() ?? [];
        };
        return [
            ...getFromConfig(this.settings.config),
            ...getFromConfig(this.settings.chatConfig),
            ...getFromConfig(this.settings.charConfig),
        ];
    }

    async handleStartup() {
        if (!this.checkExecute()) return;
        await this.performAutoExecute(this.getCommands('executeOnStartup'));
    }

    async handleUser() {
        if (!this.checkExecute()) return;
        await this.performAutoExecute(this.getCommands('executeOnUser'));
    }

    async handleAi() {
        if (!this.checkExecute()) return;
        await this.performAutoExecute(this.getCommands('executeOnAi'));
    }

    async handleChatChanged() {
        if (!this.checkExecute()) return;
        await this.performAutoExecute(this.getCommands('executeOnChatChange'));
    }

    async handleGroupMemberDraft() {
        if (!this.checkExecute()) return;
        await this.performAutoExecute(this.getCommands('executeOnGroupMemberDraft'));
    }

    async handleNewChat() {
        if (!this.checkExecute()) return;
        await this.performAutoExecute(this.getCommands('executeOnNewChat'));
    }

    /**
     * @param {string} [type] Generation type
     */
    async handleBeforeGeneration(type) {
        if (!this.checkExecute()) return;
        await this.performAutoExecute(this.getCommands('executeBeforeGeneration'), () => getMessagesForGeneration(CONDITION_MESSAGES, type));
    }

    /**
     * @param {any[]} entries Set of activated entries
     */
    async handleWIActivation(entries) {
        if (!this.checkExecute() || !Array.isArray(entries) || entries.length === 0) return;
        const automationIds = entries.map(entry => entry.automationId).filter(Boolean);
        if (automationIds.length === 0) return;

        const getFromConfig = (config) => {
            return config?.setList
                ?.map(link => link.set ? link.set.qrList.filter(qr => qr.automationId && automationIds.includes(qr.automationId)) : [])
                ?.flat() ?? [];
        };

        const qrList = [
            ...getFromConfig(this.settings.config),
            ...getFromConfig(this.settings.chatConfig),
            ...getFromConfig(this.settings.charConfig),
        ];

        await this.performAutoExecute(qrList);
    }
}
