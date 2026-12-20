import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Group chat Generate() option forwarding and dryRun force_chid', () => {
    test.beforeEach(testSetup.goST);

    test('forwards quietToLoud and force_name2 for group quiet generations in Text Completion', async ({ page }) => {
        const requests = await setupTextCompletionMock(page);
        const { betaChId } = await setupTwoMemberGroup(page);

        const reply = await page.evaluate(async (chId) => {
            const { generateQuietPrompt } = SillyTavern.getContext();
            const { power_user } = await import('./scripts/power-user.js');
            power_user.instruct.enabled = false;
            return await generateQuietPrompt({
                quietPrompt: 'Continue the scene.',
                quietToLoud: true,
                forceChId: chId,
            });
        }, betaChId);

        expect(reply).toBe('Group reply 1');
        expect(requests).toHaveLength(1);
        expect(requests[0].prompt).toContain('BETA_UNIQUE_DESC');
        expect(requests[0].prompt).not.toContain('ALPHA_UNIQUE_DESC');
        expect(requests[0].prompt.trimEnd()).toMatch(/Beta:$/);
    });

    test('forwards quietName and skipWIAN for group quiet generations', async ({ page }) => {
        const requests = await setupTextCompletionMock(page);
        const { betaChId } = await setupTwoMemberGroup(page);

        const observed = await page.evaluate(async (chId) => {
            const { eventSource, eventTypes, generateQuietPrompt } = SillyTavern.getContext();
            const { power_user } = await import('./scripts/power-user.js');
            power_user.instruct.enabled = true;
            power_user.instruct.macro = true;
            power_user.instruct.output_sequence = '\n### Response ({{name}}):\n';
            power_user.instruct.last_system_sequence = '';

            const innerEvents = [];
            const onStarted = (type, options, dryRun) => {
                innerEvents.push({ type, options, dryRun });
            };
            eventSource.on(eventTypes.GENERATION_STARTED, onStarted);
            try {
                await generateQuietPrompt({
                    quietPrompt: 'Summarize.',
                    quietToLoud: false,
                    skipWIAN: true,
                    quietName: 'Narrator',
                    forceChId: chId,
                });
            } finally {
                eventSource.removeListener(eventTypes.GENERATION_STARTED, onStarted);
            }
            return innerEvents;
        }, betaChId);

        expect(requests).toHaveLength(1);
        expect(requests[0].prompt).toContain('### Response (Narrator):');
        // Second GENERATION_STARTED is the inner Generate() triggered by generateGroupWrapper
        expect(observed).toHaveLength(2);
        expect(observed[1].options.skipWIAN).toBe(true);
        expect(observed[1].options.quietToLoud).toBe(false);
        expect(observed[1].options.force_name2).toBe(true);
    });

    test('uses force_chid instead of memberIds[0] for group dryRun prompt assembly', async ({ page }) => {
        await setupChatCompletionMock(page);
        const { betaChId } = await setupTwoMemberGroup(page);

        const dryRunPrompt = await page.evaluate(async (chId) => {
            const { eventSource, eventTypes, generate } = SillyTavern.getContext();
            let capturedChat = null;
            const onPromptReady = (eventData) => {
                if (eventData.dryRun) {
                    capturedChat = eventData.chat;
                }
            };
            eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
            try {
                await generate('normal', { force_chid: chId }, true);
            } finally {
                eventSource.removeListener(eventTypes.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
            }
            return capturedChat;
        }, betaChId);

        expect(Array.isArray(dryRunPrompt)).toBe(true);
        const combined = dryRunPrompt.map(m => String(m.content || '')).join('\n');
        expect(combined).toContain('BETA_UNIQUE_DESC');
        expect(combined).not.toContain('ALPHA_UNIQUE_DESC');
    });
});

async function waitForAppReady(page) {
    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding')
        || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('Group test user');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
}

async function setupTextCompletionMock(page) {
    const requests = [];
    await page.route('**/api/backends/text-completions/generate', async route => {
        const count = requests.push(route.request().postDataJSON());
        await route.fulfill({ json: { choices: [{ text: `Group reply ${count}` }] } });
    });

    await waitForAppReady(page);
    await page.evaluate(async () => {
        const { changeMainAPI, setOnlineStatus } = await import('./script.js');
        const { textgenerationwebui_settings } = await import('./scripts/textgen-settings.js');
        changeMainAPI('textgenerationwebui');
        Object.assign(textgenerationwebui_settings, {
            type: 'ooba',
            streaming: false,
            server_urls: { ooba: 'http://127.0.0.1:5000' },
        });
        setOnlineStatus('Valid');
    });
    return requests;
}

async function setupChatCompletionMock(page) {
    await waitForAppReady(page);
    await page.evaluate(async () => {
        const { changeMainAPI, setOnlineStatus } = await import('./script.js');
        const { oai_settings } = await import('./scripts/openai.js');
        changeMainAPI('openai');
        Object.assign(oai_settings, {
            chat_completion_source: 'custom',
            custom_model: 'group-dryrun-test-model',
            stream_openai: false,
        });
        setOnlineStatus('Valid');
    });
}

async function setupTwoMemberGroup(page) {
    return await page.evaluate(async () => {
        const { getRequestHeaders, getCharacters } = SillyTavern.getContext();
        const { openGroupById, group_generation_mode } = await import('./scripts/group-chats.js');
        const stamp = Date.now();

        const createChar = async (name, description) => {
            const body = new FormData();
            body.append('ch_name', name);
            body.append('description', description);
            body.append('first_mes', `${name} greeting`);
            const res = await fetch('/api/characters/create', {
                method: 'POST',
                headers: getRequestHeaders({ omitContentType: true }),
                body,
            });
            return await res.text();
        };

        const alphaAvatar = await createChar('Alpha', 'ALPHA_UNIQUE_DESC');
        const betaAvatar = await createChar('Beta', 'BETA_UNIQUE_DESC');

        const chatName = `group-opt-test-${stamp}`;
        const groupRes = await fetch('/api/groups/create', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                name: `Group Opt Test ${stamp}`,
                members: [alphaAvatar, betaAvatar],
                avatar_url: '',
                allow_self_responses: false,
                hideMutedSprites: false,
                activation_strategy: 0,
                generation_mode: group_generation_mode.SWAP,
                disabled_members: [],
                fav: false,
                chat_id: chatName,
                chats: [chatName],
                auto_mode_delay: 5,
            }),
        });
        const group = await groupRes.json();
        await getCharacters();
        await openGroupById(group.id);

        const chars = SillyTavern.getContext().characters;
        const alphaChId = chars.findIndex(c => c.avatar === alphaAvatar);
        const betaChId = chars.findIndex(c => c.avatar === betaAvatar);
        return { groupId: group.id, alphaChId, betaChId };
    });
}
