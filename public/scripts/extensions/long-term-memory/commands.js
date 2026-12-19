import { t } from '../../i18n.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue } from '../../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { slashCommandReturnHelper } from '../../slash-commands/SlashCommandReturnHelper.js';
import { isFalseBoolean, isTrueBoolean } from '../../utils.js';
import { add, CHAT_MODES, edit, forget, getChat, getLastRecall, getState, list, loadStatus, SCOPES, search, setChat, setChatLearned } from './memories.js';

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
    description: t`on, off or toggle. Without it, the current state is returned`,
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
    description: t`id from /memory-list or /memory-add`,
    typeList: [ARGUMENT_TYPE.STRING],
    isRequired: true,
});

/** @param {string} [defaultValue] Scope without this argument */
const createScopeArgument = defaultValue => SlashCommandNamedArgument.fromProps({
    name: 'scope',
    description: t`who knows it`,
    typeList: [ARGUMENT_TYPE.STRING],
    defaultValue,
    enumList: [
        new SlashCommandEnumValue('relationship', t`This character with this persona`),
        new SlashCommandEnumValue('character', t`This character with every persona`),
        new SlashCommandEnumValue('persona', t`Every character with this persona`),
        new SlashCommandEnumValue('chat', t`Only this chat`),
        new SlashCommandEnumValue('global', t`Everyone`),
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
        returns: t`true if memory is on, or else false`,
        help: t`Turns the long-term memory on or off.`,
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
        help: t`Returns whether the long-term memory works right now.`,
        callback: async () => {
            await loadStatus();
            return getState();
        },
    });

    addCommand({
        name: 'memory-search',
        returns: t`the memories, one per line`,
        help: t`Finds what this chat may know about something. Returns the memories from the oldest to the newest.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'tokens',
                description: t`how much to return at most`,
                typeList: [ARGUMENT_TYPE.NUMBER],
                defaultValue: '400',
            }),
            createReturnArgument(),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`what to look for`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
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
        help: t`Returns the memories that were used for the last reply in this chat.`,
        namedArgumentList: [createReturnArgument()],
        callback: args => slashCommandReturnHelper.doReturn(args.return ?? 'pipe', getLastRecall().memories, { objectToStringFunc: x => toLines(x.map(memory => memory.text)) }),
    });

    addCommand({
        name: 'memory-list',
        returns: t`the memories, one per line`,
        help: t`Returns what is remembered, the newest first. As an object, it contains the ids for /memory-edit, /memory-pin and /memory-forget.`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'from',
                description: t`which memories to return`,
                typeList: [ARGUMENT_TYPE.STRING],
                defaultValue: 'known',
                enumList: [
                    new SlashCommandEnumValue('known', t`Everything that can be remembered in this chat`),
                    new SlashCommandEnumValue('chat', t`What was learned from this chat`),
                    new SlashCommandEnumValue('all', t`The memories of all characters, personas and chats`),
                ],
                forceEnum: true,
            }),
            SlashCommandNamedArgument.fromProps({
                name: 'limit',
                description: t`how many exchanges and notes to return, everything if not set`,
                typeList: [ARGUMENT_TYPE.NUMBER],
            }),
            createReturnArgument(),
        ],
        callback: async args => slashCommandReturnHelper.doReturn(args.return ?? 'pipe', await list({ from: args.from, limit: args.limit ? Number(args.limit) : undefined }), { objectToStringFunc: x => toLines(x.flatMap(entry => entry.facts.map(fact => fact.text))) }),
    });

    addCommand({
        name: 'memory-add',
        returns: t`id of the memory, empty if it could not be added`,
        help: t`Adds something to remember.`,
        namedArgumentList: [
            createScopeArgument(SCOPES[0]),
            SlashCommandNamedArgument.fromProps({
                name: 'pin',
                description: t`whether it is in every reply`,
                typeList: [ARGUMENT_TYPE.BOOLEAN],
                defaultValue: 'false',
                enumList: commonEnumProviders.boolean('trueFalse')(),
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`what to remember`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        callback: (args, text) => add(text, { scope: args.scope, isPinned: isTrueBoolean(args.pin) }),
    });

    addCommand({
        name: 'memory-edit',
        returns: t`id of the memory from now on, empty if it could not be changed`,
        help: t`Corrects a memory, or changes who knows it. If it was learned from a chat and gets another scope, it stays even if the chat is deleted.`,
        namedArgumentList: [createIdArgument(), createScopeArgument()],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`new text. Without it, the text stays`, typeList: [ARGUMENT_TYPE.STRING] }),
        ],
        callback: (args, text) => edit(args.id, { ...(text ? { text } : {}), ...(args.scope ? { scope: args.scope } : {}) }),
    });

    addCommand({
        name: 'memory-pin',
        returns: t`id of the memory, empty if there is none`,
        help: t`Pins a memory, so that it is in every reply, or unpins it.`,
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
        returns: t`true if it was there, or else false`,
        help: t`Deletes one memory, or everything that was learned from one exchange. It is not learned again.`,
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: t`id from /memory-list`, typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        callback: async (_, id) => String(await forget(id)),
    });

    addCommand({
        name: 'memory-chat-mode',
        returns: CHAT_MODES.join(', '),
        help: t`Sets which memories this chat knows and who knows its own, or gets it if nothing is given.`,
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: t`the new mode`,
                typeList: [ARGUMENT_TYPE.STRING],
                enumList: [
                    new SlashCommandEnumValue('shared', t`shares its memories with the other chats of this character and persona`),
                    new SlashCommandEnumValue('branch', t`knows the other chats, but keeps its own memories to itself`),
                    new SlashCommandEnumValue('isolated', t`only knows itself`),
                    new SlashCommandEnumValue('off', t`has no memory`),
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
        returns: t`true if this chat is learned, false if it is private`,
        help: t`Turned off, this chat is private: it still knows the memories, but nothing new is learned from it. What was written meanwhile stays private when this is turned on again.`,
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
        returns: t`true if it was started, or else false`,
        help: t`Learns this whole chat, also what was written before memory was turned on or while the chat was private. All of it is sent to the language model, which can cost money.`,
        callback: async () => String(await setChatLearned(true)),
    });

    addCommand({
        name: 'memory-forget-chat',
        returns: t`true if it was started, or else false`,
        help: t`Forgets everything that was learned from this chat. The messages stay, and what comes next is learned again.`,
        callback: async () => String(await setChatLearned(false)),
    });

    addCommand({
        name: 'memory-panel',
        help: t`Opens the window with the memories. The next command waits until it is closed.`,
        callback: async () => {
            await openMemories();
            return '';
        },
    });
}
