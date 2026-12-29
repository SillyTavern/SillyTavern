import { t } from '../../i18n.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue } from '../../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { slashCommandReturnHelper } from '../../slash-commands/SlashCommandReturnHelper.js';
import { isFalseBoolean, isTrueBoolean } from '../../utils.js';
import { add, cancelLearning, CHAT_MODES, edit, forget, getChat, getLastRecall, getState, list, loadStatus, SCOPES, search, setChat, setChatLearned, setRelearned } from './memories.js';

/**
 * @param {string} value Value from a command
 * @param {boolean} current Value that 'toggle' turns around
 * @returns {boolean|null} What the user wants, null if it is none of on, off and toggle
 */
function parseSwitch(value, current) {
    if (value.toLowerCase() === 'toggle') {
        return !current;
    }
    return isTrueBoolean(value) ? true : isFalseBoolean(value) ? false : null;
}

const toLines = texts => texts.map(x => x.replace(/\s+/g, ' ')).join('\n');

const createSwitchArgument = () => SlashCommandArgument.fromProps({
    description: t`on, off or toggle`,
    typeList: [ARGUMENT_TYPE.STRING],
    enumList: commonEnumProviders.boolean('onOffToggle')(),
});

const createReturnArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'return',
    description: t`how to return the result`,
    typeList: [ARGUMENT_TYPE.STRING],
    defaultValue: 'pipe',
    enumList: slashCommandReturnHelper.enumList({ allowObject: true, allowPopup: true }),
    forceEnum: true,
});

const createIdArgument = () => SlashCommandNamedArgument.fromProps({
    name: 'id',
    description: t`memory id from /memory-list or /memory-add`,
    typeList: [ARGUMENT_TYPE.STRING],
    isRequired: true,
});

/** @param {string} [defaultValue] Scope without this argument */
const createScopeArgument = defaultValue => SlashCommandNamedArgument.fromProps({
    name: 'scope',
    description: t`where the memory is available`,
    typeList: [ARGUMENT_TYPE.STRING],
    defaultValue,
    enumList: [
        new SlashCommandEnumValue('relationship', t`This character with this persona`),
        new SlashCommandEnumValue('character', t`This character with every persona`),
        new SlashCommandEnumValue('persona', t`Every character with this persona`),
        new SlashCommandEnumValue('chat', t`Only this chat`),
        new SlashCommandEnumValue('global', t`All characters and personas`),
    ],
    forceEnum: true,
});

/**
 * Adds a command that never breaks a script: if something goes wrong, the user is told and the result is empty.
 * @param {object} props What SlashCommand.fromProps() needs, with a short `help`
 */
function addCommand({ callback, help, ...props }) {
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        ...props,
        helpString: `<div>${help}</div>`,
        callback: async (args, value) => {
            try {
                return await callback(args, String(value ?? '').trim());
            } catch (error) {
                console.error('Long-term Memory:', error);
                toastr.error(error.message, t`Long-term Memory`);
                return '';
            }
        },
    }));
}

/**
 * @param {object} actions What only the interface can do
 * @param {(isEnabled: boolean) => Promise<boolean>} actions.setEnabled Turns memory on or off. Returns whether it is on
 * @param {() => Promise<void>} actions.openMemories Shows the memories
 */
export function registerCommands({ setEnabled, openMemories }) {
    addCommand({
        name: 'memory',
        returns: t`true or false`,
        help: t`Turns long-term memory on or off. Returns the current state if no argument is given.`,
        unnamedArgumentList: [createSwitchArgument()],
        callback: async (_, value) => {
            await loadStatus();
            const isOn = !['off', 'setup'].includes(getState());
            const wanted = value ? parseSwitch(value, isOn) : isOn;
            if (wanted === null) {
                return '';
            }
            return String(wanted === isOn ? isOn : await setEnabled(wanted));
        },
    });

    addCommand({
        name: 'memory-state',
        returns: 'setup, off, starting, problem, ready',
        help: t`Returns the state of long-term memory.`,
        callback: async () => {
            await loadStatus();
            return getState();
        },
    });

    addCommand({
        name: 'memory-search',
        returns: t`the memories, one per line`,
        help: t`Finds memories available in this chat. Returns them from oldest to newest.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'tokens',
                description: t`maximum size of the result in tokens`,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '400',
            }),
            createReturnArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`search text`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        callback: async (args, query) => {
            const maxTokens = Number(args.tokens) > 0 ? Number(args.tokens) : undefined;
            const memories = await search(query, { maxTokens });
            return slashCommandReturnHelper.doReturn(args.return ?? 'pipe', memories, { objectToStringFunc: x => toLines(x.map(memory => memory.text)) });
        },
    });

    addCommand({
        name: 'memory-used',
        returns: t`the memories, one per line`,
        help: t`Returns the memories used for the last reply in this chat.`,
        namedArgumentList: [createReturnArgument()],
        callback: args => slashCommandReturnHelper.doReturn(args.return ?? 'pipe', getLastRecall().memories, { objectToStringFunc: x => toLines(x.map(memory => memory.text)) }),
    });

    addCommand({
        name: 'memory-list',
        returns: t`the memories, one per line`,
        help: t`Returns memories from newest to oldest. Objects contain the ids for /memory-edit, /memory-pin and /memory-forget.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'from',
                description: t`which memories to return`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'known',
                enumList: [
                    new SlashCommandEnumValue('known', t`Available in this chat`),
                    new SlashCommandEnumValue('chat', t`Learned from this chat`),
                    new SlashCommandEnumValue('all', t`All characters, personas and chats`),
                ],
                forceEnum: true,
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'limit',
                description: t`maximum number of exchanges and added memories, unlimited if not set`,
                typeList: [ARGUMENT_TYPE.NUMBER],
            }),
            createReturnArgument(),
        ],
        callback: async args => slashCommandReturnHelper.doReturn(args.return ?? 'pipe', await list({ from: args.from, limit: args.limit ? Number(args.limit) : undefined }), { objectToStringFunc: x => toLines(x.flatMap(entry => entry.facts.map(fact => fact.text))) }),
    });

    addCommand({
        name: 'memory-add',
        returns: t`id of the memory, empty if it could not be added`,
        help: t`Adds a memory. Returns its id.`,
        namedArgumentList: [
            createScopeArgument(SCOPES[0]),
            SlashCommandNamedArgument.fromProps({
                name: 'pin',
                description: t`always include in the prompt`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
                enumList: commonEnumProviders.boolean('trueFalse')(),
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`memory text`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        callback: (args, text) => add(text, { scope: args.scope, isPinned: isTrueBoolean(args.pin) }),
    });

    addCommand({
        name: 'memory-edit',
        returns: t`new id of the memory, empty if it could not be changed`,
        help: t`Changes the text or scope of a memory. With a new scope, the memory is kept when its chat is deleted.`,
        namedArgumentList: [createIdArgument(), createScopeArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`new text, unchanged if not set`, typeList: [ARGUMENT_TYPE.STRING] }),
        ],
        callback: (args, text) => edit(args.id, { ...(text ? { text } : {}), ...(args.scope ? { scope: args.scope } : {}) }),
    });

    addCommand({
        name: 'memory-pin',
        returns: t`id of the memory, empty if not found`,
        help: t`Pins or unpins a memory. Pinned memories are always included in the prompt.`,
        namedArgumentList: [createIdArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`on or off`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'on',
                enumList: commonEnumProviders.boolean('onOff')(),
            }),
        ],
        callback: (args, value) => edit(args.id, { isPinned: !isFalseBoolean(value) }),
    });

    addCommand({
        name: 'memory-forget',
        returns: t`true if found, false otherwise`,
        help: t`Deletes a memory, or all memories of an exchange.`,
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`memory or exchange id from /memory-list`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        callback: async (_, id) => String(await forget(id)),
    });

    addCommand({
        name: 'memory-chat-mode',
        returns: CHAT_MODES.join(', '),
        help: t`Sets the memory mode of this chat. Returns the current mode if no argument is given.`,
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`memory mode`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumList: [
                    new SlashCommandEnumValue('shared', t`Shared (character and persona)`),
                    new SlashCommandEnumValue('branch', t`Branch (keep new memories in this chat)`),
                    new SlashCommandEnumValue('isolated', t`Isolated (this chat only)`),
                    new SlashCommandEnumValue('off', t`Disabled`),
                ],
                forceEnum: true,
            }),
        ],
        callback: async (_, value) => {
            const mode = /** @type {any} */ (value.toLowerCase());
            return mode && !await setChat({ mode }) ? '' : getChat()?.mode ?? '';
        },
    });

    addCommand({
        name: 'memory-chat-learning',
        returns: t`true or false`,
        help: t`Turns learning from this chat on or off. Messages written while it is off are never learned automatically. Returns the current state if no argument is given.`,
        unnamedArgumentList: [createSwitchArgument()],
        callback: async (_, value) => {
            if (value) {
                const learn = parseSwitch(value, !!getChat()?.learn);
                if (learn === null || !await setChat({ learn })) {
                    return '';
                }
            }
            return String(getChat()?.learn ?? '');
        },
    });

    addCommand({
        name: 'memory-learn-chat',
        returns: t`true if started, false otherwise`,
        help: t`Learns the whole chat, including messages that were skipped before. All messages are sent to the language model. This may incur usage charges.`,
        callback: async () => String(await setChatLearned(true)),
    });

    addCommand({
        name: 'memory-forget-chat',
        returns: t`true if started, false otherwise`,
        help: t`Deletes all memories learned from this chat.`,
        callback: async () => String(await setChatLearned(false)),
    });

    addCommand({
        name: 'memory-relearn',
        returns: t`number of exchanges`,
        help: t`Relearns exchanges whose memories are missing in Hindsight or outdated. Their messages are sent to the language model. This may incur usage charges.`,
        callback: async () => String(await setRelearned()),
    });

    addCommand({
        name: 'memory-cancel-learning',
        returns: t`number of canceled exchanges`,
        help: t`Cancels learning that was started with /memory-learn-chat or /memory-relearn.`,
        callback: async () => String(await cancelLearning()),
    });

    addCommand({
        name: 'memory-panel',
        help: t`Opens the Memories window. Waits until it is closed.`,
        callback: async () => {
            await openMemories();
            return '';
        },
    });
}
