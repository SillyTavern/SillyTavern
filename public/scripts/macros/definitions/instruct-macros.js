import { MacroRegistry, MacroCategory } from '../engine/MacroRegistry.js';

/**
 * Names of the macros that exposed the instruct template, the Advanced Formatting system prompt and
 * the context template. The first name of each entry is the primary one, the rest are aliases.
 * Those features only formatted Text Completion prompts and were removed, so every one of these
 * macros returns an empty string. They stay registered so that cards and presets that use them
 * do not show the raw macro.
 * @type {string[][]}
 */
export const REMOVED_INSTRUCT_MACROS = [
    ['instructStoryStringPrefix'],
    ['instructStoryStringSuffix'],
    ['instructUserPrefix', 'instructInput'],
    ['instructUserSuffix'],
    ['instructAssistantPrefix', 'instructOutput'],
    ['instructAssistantSuffix', 'instructSeparator'],
    ['instructSystemPrefix'],
    ['instructSystemSuffix'],
    ['instructFirstAssistantPrefix', 'instructFirstOutputPrefix', 'instructFirstOutput'],
    ['instructLastAssistantPrefix', 'instructLastOutputPrefix', 'instructLastOutput'],
    ['instructStop'],
    ['instructUserFiller'],
    ['instructSystemInstructionPrefix'],
    ['instructFirstUserPrefix', 'instructFirstInput'],
    ['instructLastUserPrefix', 'instructLastInput'],
    ['systemPrompt'],
    ['defaultSystemPrompt', 'instructSystem', 'instructSystemPrompt'],
    ['exampleSeparator', 'chatSeparator'],
    ['chatStart'],
];

/**
 * Registers the removed instruct, system prompt and context template macros. Each returns an empty string.
 */
export function registerInstructMacros() {
    for (const [primary, ...aliasNames] of REMOVED_INSTRUCT_MACROS) {
        MacroRegistry.registerMacro(primary, {
            category: MacroCategory.PROMPTS,
            description: 'Removed with the Text Completion templates. Always empty.',
            aliases: aliasNames.length > 0 ? aliasNames.map(alias => ({ alias })) : undefined,
            handler: () => '',
        });
    }
}
