import { t } from './i18n.js';
import { ASK_USER } from './tool-access.js';
import { ToolManager } from './tool-calling.js';
import { askForAnswer } from './tool-questions.js';

/** Registers the tool with which the model asks the user a question while it writes a reply. */
export function initAskUserTool() {
    ToolManager.registerFunctionTool({
        name: ASK_USER,
        displayName: t`Ask the user`,
        description: 'Show the user a question with options to click, and wait for the answer. Use this instead of asking in your text whenever the user should decide something or you need something only the user knows. This also goes for stories and roleplay, for example when there are several ways to go on. Give two to five options when you can. The user can always write an own answer instead.',
        parameters: {
            type: 'object',
            properties: {
                question: { type: 'string', description: 'The question, in the language of the chat' },
                options: {
                    type: 'array',
                    description: 'Answers the user can pick from. Leave it out for an open question.',
                    items: {
                        type: 'object',
                        properties: {
                            label: { type: 'string', description: 'The answer in a few words' },
                            description: { type: 'string', description: 'What it means, if the label does not say it' },
                        },
                        required: ['label'],
                    },
                },
                multiple: { type: 'boolean', description: 'Whether the user can pick several options' },
            },
            required: ['question'],
        },
        formatMessage: () => t`Waiting for your answer`,
        action: async ({ question, options, multiple }, { askForm }) => {
            // Models do not always follow the schema
            const choices = (Array.isArray(options) ? options : [])
                .map(option => typeof option === 'string' ? { value: option } : { value: String(option?.label ?? ''), description: option?.description })
                .filter(option => option.value);
            const answer = await askForAnswer({ question, options: choices, multiple: multiple === true, freeText: true, isFormatted: true }, '', askForm);
            return answer === null ? 'The user skipped the question.' : `The user answered: ${[answer].flat().join(', ')}`;
        },
    });
}
