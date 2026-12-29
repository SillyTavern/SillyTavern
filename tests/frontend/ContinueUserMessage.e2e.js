import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * Runs cleanUpMessage with a sequence-based instruct template (modelled on Gemma 4)
 * and a chat whose last message is either a user or a character message.
 * Restores the original instruct settings and chat afterwards.
 * @param {import('@playwright/test').Page} page
 * @param {object} params
 * @param {string} params.getMessage Raw text returned by the backend
 * @param {boolean} params.isContinue Whether the generation is a continuation
 * @param {boolean} params.lastIsUser Whether the last chat message is a user message
 * @param {string} [params.continuedText] Text that was there before the continuation
 * @param {object} [params.instruct] Changes to the instruct template
 * @param {string[]} [params.stoppingStrings] Stopping strings
 * @param {boolean} [params.trimSentences] Whether incomplete sentences are removed
 * @returns {Promise<string>} Cleaned up message
 */
async function cleanUpWithInstruct(page, { getMessage, isContinue, lastIsUser, continuedText, instruct, stoppingStrings = [], trimSentences = false }) {
    return await page.evaluate(async ({ getMessage, isContinue, lastIsUser, continuedText, instruct, stoppingStrings, trimSentences }) => {
        /** @type {import('../../public/script.js')} */
        const { cleanUpMessage, chat, name2 } = await import('./script.js');
        /** @type {import('../../public/scripts/power-user.js')} */
        const { power_user } = await import('./scripts/power-user.js');

        const originalInstruct = structuredClone(power_user.instruct);
        const originalTrimSpaces = power_user.trim_spaces;
        const originalTrimSentences = power_user.trim_sentences;
        const originalChat = chat.splice(0, chat.length);

        power_user.trim_spaces = true;
        power_user.trim_sentences = trimSentences;
        Object.assign(power_user.instruct, {
            enabled: true,
            wrap: false,
            macro: true,
            names_behavior: 'force',
            sequences_as_stop_strings: true,
            stop_sequence: '',
            input_sequence: '<|turn>user\n',
            output_sequence: '<|turn>model\n',
            first_output_sequence: '',
            last_output_sequence: '',
            system_sequence: '<|turn>system\n',
            input_suffix: '',
            ...instruct,
        });

        chat.push({
            name: lastIsUser ? 'User' : 'Assistant',
            is_user: lastIsUser,
            is_system: false,
            send_date: new Date().toISOString(),
            mes: 'Original text',
            extra: {},
        });

        try {
            return cleanUpMessage({ getMessage: getMessage.replaceAll('{{name}}', name2), isImpersonate: false, isContinue, stoppingStrings, continuedText });
        } finally {
            Object.assign(power_user.instruct, originalInstruct);
            power_user.trim_spaces = originalTrimSpaces;
            power_user.trim_sentences = originalTrimSentences;
            chat.splice(0, chat.length, ...originalChat);
        }
    }, { getMessage, isContinue, lastIsUser, continuedText, instruct, stoppingStrings, trimSentences });
}

test.describe('Continue on a user message with instruct sequences', () => {
    test.beforeEach(async ({ page }) => {
        // Instruct mode does nothing in Chat Completion, and that may be the saved API of the test server.
        await page.route('**/api/settings/get', async route => {
            const response = await route.fetch();
            const data = await response.json();
            data.settings = JSON.stringify({ ...JSON.parse(data.settings), firstRun: false, main_api: 'kobold' });
            await route.fulfill({ response, json: data });
        });
        await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
        await testSetup.awaitST({ page });
    });

    for (const stream of [false, true]) {
        test(`preserves the user's original text across two continuations (streaming: ${stream})`, async ({ page }) => {
            const replies = [' sat down.', ' I waited.'];
            const requests = [];
            await page.route('**/api/backends/text-completions/generate', route => {
                requests.push(Boolean(route.request().postDataJSON().stream));
                const chunks = [replies.shift(), '\n<|tu', 'rn>model\nThis is the character reply.'];
                if (stream) {
                    const events = chunks.map(text => `data: ${JSON.stringify({ choices: [{ text }] })}\n\n`);
                    return route.fulfill({ contentType: 'text/event-stream', body: events.join('') + 'data: [DONE]\n\n' });
                }
                return route.fulfill({ json: { choices: [{ text: chunks.join('') }] } });
            });
            await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
            const result = await page.evaluate(async stream => {
                const { Generate, changeMainAPI, chat, newAssistantChat, sendMessageAsUser, setOnlineStatus } = await import('/script.js');
                const { power_user } = await import('/scripts/power-user.js');
                const { textgenerationwebui_settings } = await import('/scripts/textgen-settings.js');
                await newAssistantChat({ temporary: true });
                changeMainAPI('textgenerationwebui');
                Object.assign(textgenerationwebui_settings, { type: 'generic', streaming: stream, bypass_status_check: true });
                Object.assign(power_user.instruct, { enabled: true, output_sequence: '<|turn>model\n', sequences_as_stop_strings: true });
                setOnlineStatus('Valid');
                await sendMessageAsUser('I typed <|endoftext|> and');
                await Generate('continue');
                const first = chat.at(-1).mes;
                await Generate('continue');
                const last = chat.at(-1);
                return { first, second: last.mes, swipe: last.swipes[last.swipe_id], isUser: last.is_user };
            }, stream);

            expect(requests).toEqual([stream, stream]);
            expect(result).toEqual({
                first: 'I typed <|endoftext|> and sat down.',
                second: 'I typed <|endoftext|> and sat down. I waited.',
                swipe: 'I typed <|endoftext|> and sat down. I waited.',
                isUser: true,
            });
        });
    }

    test('cuts the continuation where the character turn starts', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: ' and that is all I wanted to say.\n<|turn>model\n<think>The user is done.</think>Glad to hear it!',
            isContinue: true,
            lastIsUser: true,
        });

        expect(result).toBe('and that is all I wanted to say.');
    });

    test('keeps a continuation that stays inside the user turn', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: ' and that is all I wanted to say.',
            isContinue: true,
            lastIsUser: true,
        });

        expect(result).toBe('and that is all I wanted to say.');
    });

    test('keeps sequences that the user wrote', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: 'Tell the USER: and the ASSISTANT: to buy milk and bread.\nASSISTANT: Sure!',
            continuedText: 'Tell the USER: and the ASSISTANT: to buy milk',
            isContinue: true,
            lastIsUser: true,
            instruct: { input_sequence: 'USER: ', output_sequence: 'ASSISTANT: ' },
        });

        expect(result).toBe('Tell the USER: and the ASSISTANT: to buy milk and bread.');
    });

    test('keeps a stop sequence that the user wrote', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: 'The tag <|im_end|> ends it all.<|im_end|>',
            continuedText: 'The tag <|im_end|> ends it',
            isContinue: true,
            lastIsUser: true,
            instruct: { stop_sequence: '<|im_end|>', sequences_as_stop_strings: false },
        });

        expect(result).toBe('The tag <|im_end|> ends it all.');
    });

    test('keeps the text of the user when trimming the end', async ({ page }) => {
        const continuedText = 'Hello there. Look at this\nRob';
        const params = { continuedText, isContinue: true, lastIsUser: true };

        expect(await cleanUpWithInstruct(page, { ...params, getMessage: `${continuedText} and`, trimSentences: true })).toBe(`${continuedText} and`);
        expect(await cleanUpWithInstruct(page, { ...params, getMessage: continuedText, stoppingStrings: ['\nRobin:'] })).toBe(continuedText);
    });

    test('cuts at the input suffix when the template has no output sequence', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: ' and that is all I wanted to say.[/INST] Glad to hear it!',
            isContinue: true,
            lastIsUser: true,
            instruct: { input_sequence: '[INST]', input_suffix: '[/INST]', output_sequence: '' },
        });

        expect(result).toBe('and that is all I wanted to say.');
    });

    test('cuts at an output sequence that contains the character name', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: ' and that is all I wanted to say.\n<|im_start|>{{name}}\nGlad to hear it!',
            isContinue: true,
            lastIsUser: true,
            instruct: { input_sequence: '<|im_start|>{{name}}\n', output_sequence: '<|im_start|>{{name}}\n' },
        });

        expect(result).toBe('and that is all I wanted to say.');
    });

    test('still strips a leaked output sequence when continuing a character message', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: '<|turn>model\nGlad to hear it!',
            isContinue: true,
            lastIsUser: false,
        });

        expect(result).toBe('Glad to hear it!');
    });

    test('still strips a leaked output sequence on a normal reply', async ({ page }) => {
        const result = await cleanUpWithInstruct(page, {
            getMessage: '<|turn>model\nGlad to hear it!',
            isContinue: false,
            lastIsUser: true,
        });

        expect(result).toBe('Glad to hear it!');
    });
});
