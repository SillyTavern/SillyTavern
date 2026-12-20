import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { createCharacters, deleteTestData, mockDecisionServer, mockWriter, run, setupDecisions } from './decision-test-utils.js';

const choose = name => ({ type: 'choice', choice: name, confidence: 0.9, probabilities: { [name]: 1 } });

/** @type {string[]} */
let avatars = [];
/** @type {string[]} */
let groups = [];

/**
 * Saves two writers that differ in everything a profile contains, and an adaptive profile that uses both.
 * @param {import('@playwright/test').Page} page Page
 */
async function createProfiles(page) {
    await page.evaluate(async () => {
        const { openai_settings, openai_setting_names, oai_settings, proxies } = await import('./scripts/openai.js');
        const { secret_state } = await import('./scripts/secrets.js');
        const addPreset = (name, preset) => { openai_setting_names[name] = openai_settings.push(preset) - 1; };
        const prompts = text => ({
            prompts: oai_settings.prompts.map(x => x.identifier === 'main' ? { ...x, content: text } : x),
            prompt_order: structuredClone(oai_settings.prompt_order),
        });
        addPreset('Fast preset', { temperature: 0.3, openai_max_context: 16000, openai_max_tokens: 111, stream_openai: true, function_calling: false, ...prompts('FAST MAIN PROMPT') });
        addPreset('Quality preset', { temperature: 0.9, openai_max_context: 64000, openai_max_tokens: 2222, stream_openai: false, function_calling: true, ...prompts('QUALITY MAIN PROMPT') });
        proxies.push({ name: 'My proxy', url: 'https://proxy.example/v1', password: 'proxy-password' });
        secret_state.api_key_openai = [{ id: 'openai-key', value: '***', label: 'A', active: true }];
        secret_state.api_key_claude = [{ id: 'claude-key', value: '***', label: 'B', active: true }];
        SillyTavern.getContext().extensionSettings.connectionManager.profiles.push(
            { id: 'fast-id', mode: 'cc', name: 'Fast', api: 'openai', model: 'gpt-4o-mini', preset: 'Fast preset', 'secret-id': 'openai-key', 'stop-strings': '["FASTSTOP"]', proxy: 'None', description: 'Everyday talk' },
            { id: 'quality-id', mode: 'cc', name: 'Quality', api: 'claude', model: 'claude-sonnet-4-5', preset: 'Quality preset', 'secret-id': 'claude-key', 'stop-strings': '["QUALITYSTOP"]', proxy: 'None', description: 'Important scenes' },
        );
    });
    expect(await run(page, '/profile-save kind=adaptive data={"candidates":["Fast","Quality"]} Story | /route Story')).toBe('Story');
}

/** @param {import('@playwright/test').Page} page Page */
async function openCharacter(page) {
    avatars = await createCharacters(page, [{ name: 'Mira', description: 'An innkeeper.', first_mes: 'Welcome.' }]);
    await page.evaluate(async avatar => {
        const { characters, selectCharacterById } = await import('./script.js');
        await selectCharacterById(characters.findIndex(x => x.avatar === avatar));
    }, avatars[0]);
    await expect.poll(() => getTexts(page)).toEqual(['Welcome.']);
}

const getTexts = page => page.evaluate(() => SillyTavern.getContext().chat.filter(x => !x.is_system).map(x => x.mes));
const getLast = page => page.evaluate(() => structuredClone(SillyTavern.getContext().chat.at(-1)));
const isIdle = page => page.waitForFunction(() => document.body.dataset.generating !== 'true' && SillyTavern.getContext().swipe.isAllowed());
const getLiveSettings = page => page.evaluate(async () => JSON.stringify([(await import('./scripts/openai.js')).oai_settings, (await import('./scripts/power-user.js')).power_user.custom_stopping_strings, SillyTavern.getContext().mainApi, SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile]));
/** Sends a message. The button does nothing while the app still finishes the last reply, and nothing on the page tells when that is. */
const send = async (page, text) => {
    const input = page.locator('#send_textarea');
    await input.fill(text);
    await expect(async () => {
        if (await input.inputValue()) await page.locator('#send_but').click();
        await expect(input).toHaveValue('', { timeout: 500 });
    }).toPass({ timeout: 15000 });
};
/** Sends the first message of a test, which stays in the input if no reply can be written */
const trySending = async (page, text) => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
};
/** Waits until the new swipe is written */
const swipe = async page => {
    const count = await page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipes.length);
    await page.evaluate(() => { SillyTavern.getContext().swipe.right(); });
    await expect.poll(() => page.evaluate(() => SillyTavern.getContext().chat.at(-1).swipes.filter(Boolean).length)).toBe(count + 1);
};
const getWriters = requests => requests.map(x => x.model);

test.beforeEach(setupDecisions);
test.afterEach(async ({ page }) => {
    await deleteTestData(page, avatars, groups);
    avatars = [];
    groups = [];
});

test.describe('Adaptive writer', () => {
    test('the chosen profile governs the whole request, and nothing is selected for it', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'She smiles.');
        await createProfiles(page);
        const answers = ['Quality', 'Fast'];
        const asked = await mockDecisionServer(page, () => choose(answers[asked.length - 1]));
        const before = await getLiveSettings(page);

        await send(page, 'I finally tell her the truth.');
        await expect.poll(() => getTexts(page)).toEqual(['Welcome.', 'I finally tell her the truth.', 'She smiles.']);
        await isIdle(page);
        await send(page, 'One ale, please.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(5);
        await isIdle(page);

        expect(written).toHaveLength(2);
        const [quality, fast] = written;
        expect(quality).toMatchObject({ chat_completion_source: 'claude', model: 'claude-sonnet-4-5', temperature: 0.9, max_tokens: 2222, stream: false, secret_id: 'claude-key', stop: ['QUALITYSTOP'] });
        expect(fast).toMatchObject({ chat_completion_source: 'openai', model: 'gpt-4o-mini', temperature: 0.3, max_tokens: 111, stream: true, secret_id: 'openai-key', stop: ['FASTSTOP'] });
        expect(JSON.stringify(quality.messages)).toContain('QUALITY MAIN PROMPT');
        expect(JSON.stringify(quality.messages)).not.toContain('FAST MAIN PROMPT');
        expect(JSON.stringify(fast.messages)).toContain('FAST MAIN PROMPT');
        expect(fast.messages.at(-1).content, 'the message is in the prompt').toContain('One ale, please.');

        expect(await getLiveSettings(page), 'the selected connection is the same as before').toBe(before);
        const last = await getLast(page);
        expect(last.extra).toMatchObject({ api: 'openai', model: 'gpt-4o-mini', route: { profileId: 'fast-id', name: 'Fast', reason: 'decision' } });
        expect(last.swipe_info[0].extra.route, 'saved with the swipe').toEqual(last.extra.route);
        expect(JSON.stringify(last.extra.route)).not.toMatch(/key|http|PROMPT/);

        expect(asked).toHaveLength(2);
        expect(Object.values(asked[0].body.questions)[0].criteria).toEqual({ Fast: 'Everyday talk', Quality: 'Important scenes' });
        expect(asked[0].body.state.messages.at(-1)).toEqual({ speaker: 'User', role: 'user', text: 'I finally tell her the truth.' });
        expect(JSON.stringify(asked)).not.toMatch(/MAIN PROMPT|claude-key|openai-key|claude-sonnet/);
    });

    test('a swipe keeps its writer or decides again, and a continue always keeps it', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, (_, index) => `Reply ${index}.`);
        await createProfiles(page);
        const answers = ['Quality', 'Fast', 'Quality'];
        const asked = await mockDecisionServer(page, () => choose(answers[asked.length - 1]));

        await send(page, 'Hello.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        await isIdle(page);
        await swipe(page);
        await isIdle(page);
        expect(asked, 'kept without asking').toHaveLength(1);
        expect(getWriters(written)).toEqual(['claude-sonnet-4-5', 'claude-sonnet-4-5']);
        expect((await getLast(page)).extra.route.reason).toBe('kept');

        await run(page, '/route swipe=reroute');
        await swipe(page);
        await isIdle(page);
        expect(asked).toHaveLength(2);
        expect(getWriters(written)).toEqual(['claude-sonnet-4-5', 'claude-sonnet-4-5', 'gpt-4o-mini']);

        await run(page, '/continue await=true');
        await isIdle(page);
        expect(asked, 'a continue never asks').toHaveLength(2);
        expect(written.at(-1).model).toBe('gpt-4o-mini');
        const last = await getLast(page);
        expect(last.swipe_info.map(x => x.extra.route.profileId)).toEqual(['quality-id', 'quality-id', 'fast-id']);
    });

    test('a connection can be chosen for one reply only', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        const asked = await mockDecisionServer(page, () => choose('Fast'));
        expect(await run(page, '/route-pin Quality')).toBe('Quality');
        await send(page, 'Hello.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        await isIdle(page);
        expect(asked).toHaveLength(0);
        expect((await getLast(page)).extra.route).toEqual({ profileId: 'quality-id', name: 'Quality', reason: 'pin' });
        expect(await run(page, '/route-pin')).toBe('');
        await send(page, 'And now?');
        await expect.poll(async () => (await getTexts(page)).length).toBe(5);
        expect(getWriters(written)).toEqual(['claude-sonnet-4-5', 'gpt-4o-mini']);
    });

    test('without a valid decision, only the fallback of the route may write', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        // Not one of the options: a name of another profile, or text that looks like a command
        const asked = await mockDecisionServer(page, () => choose('/route-pin Quality | /echo hacked'));
        await trySending(page, 'Hello.');
        await expect(page.locator('.toast-error')).toContainText('did not', { ignoreCase: true });
        await isIdle(page);
        expect(written, 'nothing is written by the selected connection either').toHaveLength(0);
        expect(await getTexts(page)).toEqual(['Welcome.']);
        await expect(page.locator('#send_textarea'), 'the message is not lost').toHaveValue('Hello.');
        expect(await run(page, '/route-pin'), 'the answer was not run').toBe('');

        await page.evaluate(() => {
            const { profiles } = SillyTavern.getContext().extensionSettings.connectionManager;
            profiles.find(x => x.name === 'Story').fallbackProfileId = 'fast-id';
        });
        await page.locator('#send_but').click();
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        expect(getWriters(written)).toEqual(['gpt-4o-mini']);
        expect((await getLast(page)).extra.route.reason).toBe('fallback');
        expect(asked).toHaveLength(2);
    });

    test('background requests, dry runs and chats without a route use the selected connection', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'Background.');
        await createProfiles(page);
        const asked = await mockDecisionServer(page, () => choose('Fast'));
        expect(await run(page, '/gen Summarize')).toBe('Background.');
        expect(await run(page, '/genraw Summarize')).toBe('Background.');
        await page.evaluate(async () => await SillyTavern.getContext().generate('normal', {}, true));
        expect(asked).toHaveLength(0);
        expect(getWriters(written)).toEqual(['writer-test-model', 'writer-test-model']);

        expect(await run(page, '/route scope=chat off')).toBe('');
        await send(page, 'Hello.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        expect(asked).toHaveLength(0);
        expect(written.at(-1).model).toBe('writer-test-model');
        expect((await getLast(page)).extra).not.toHaveProperty('route');
        expect(await run(page, '/route scope=chat <None>')).toBe('Story');
    });

    test('tool calls keep the writer, even if its profile is changed meanwhile', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, (_, index) => index === 0
            ? { content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'look_up', arguments: '{"topic":"ale"}' } }] }
            : 'It is brewed here.');
        await createProfiles(page);
        const asked = await mockDecisionServer(page, () => choose('Quality'));
        await page.evaluate(() => SillyTavern.getContext().registerFunctionTool({
            name: 'look_up',
            displayName: 'Look up',
            description: 'Looks something up',
            parameters: { type: 'object', properties: { topic: { type: 'string' } } },
            action: () => {
                const profile = SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.id === 'quality-id');
                Object.assign(profile, { model: 'another-model', preset: 'Fast preset' });
                return 'A dark ale';
            },
        }));
        await send(page, 'What is this?');
        await expect.poll(async () => (await getTexts(page)).at(-1)).toBe('It is brewed here.');
        await isIdle(page);
        expect(asked, 'decided once').toHaveLength(1);
        expect(written).toHaveLength(2);
        for (const request of written) {
            expect(request).toMatchObject({ model: 'claude-sonnet-4-5', temperature: 0.9, secret_id: 'claude-key' });
            expect(JSON.stringify(request.messages)).toContain('QUALITY MAIN PROMPT');
        }
        expect(JSON.stringify(written[1].messages)).toContain('A dark ale');
        expect((await getLast(page)).extra).toMatchObject({ api: 'claude', model: 'claude-sonnet-4-5' });
        expect((await getLast(page)).extra.swipe_tool_calls).toMatchObject([{ api: 'claude', model: 'claude-sonnet-4-5', tool_invocations: [{ name: 'look_up' }] }]);
    });

    test('stopping while it decides writes nothing and keeps the message', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        await page.route('**/api/provider-request/send', () => { });
        await trySending(page, 'Hello.');
        await page.locator('#mes_stop').click();
        await isIdle(page);
        expect(written).toHaveLength(0);
        expect(await getTexts(page)).toEqual(['Welcome.']);
        await expect(page.locator('#send_textarea')).toHaveValue('Hello.');
    });

    test('stopping a streamed reply keeps its text and its writer, and ends the request', async ({ page }) => {
        // A real server that writes one word at a time and never finishes
        const requests = [];
        const server = createServer((request, response) => {
            const entry = { closed: false };
            requests.push(entry);
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            const timer = setInterval(() => response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'word ' } }] })}\n\n`), 50);
            response.on('close', () => { clearInterval(timer); entry.closed = true; });
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
        try {
            await openCharacter(page);
            await mockWriter(page, () => '');
            await page.unroute('**/api/backends/chat-completions/generate');
            await createProfiles(page);
            await mockDecisionServer(page, () => choose('Fast'));
            const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
            await page.evaluate(url => {
                const profile = SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.id === 'fast-id');
                Object.assign(profile, { api: 'custom', model: 'slow-model', 'api-url': url });
                delete profile['secret-id'];
            }, `http://127.0.0.1:${port}/v1`);
            const stop = async count => {
                await expect(page.locator('#chat .last_mes .mes_text')).toContainText('word word');
                await page.locator('#mes_stop').click();
                await isIdle(page);
                await expect.poll(() => requests.map(x => x.closed)).toEqual(Array(count).fill(true));
            };
            // Saving the chat takes longer than the next click
            await page.route('**/api/chats/save', async route => {
                await new Promise(resolve => setTimeout(resolve, 350));
                await route.continue();
            });
            await send(page, 'Hello.');
            await stop(1);
            expect(await getLast(page)).toMatchObject({ mes: expect.stringContaining('word word'), extra: { model: 'slow-model', route: { profileId: 'fast-id' } } });

            await page.evaluate(() => { SillyTavern.getContext().swipe.right(); });
            await expect.poll(() => requests.length).toBe(2);
            await stop(2);
            const last = await getLast(page);
            expect(last.swipes).toHaveLength(2);
            expect(last.swipe_info.map(x => x.extra.route.reason)).toEqual(['decision', 'kept']);
        } finally {
            server.closeAllConnections();
            server.close();
        }
    });

    test('fixed rules exclude connections before the model is asked', async ({ page }) => {
        await openCharacter(page);
        await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        const asked = await mockDecisionServer(page, () => choose('Fast'));
        await page.evaluate(async () => {
            const { secret_state } = await import('./scripts/secrets.js');
            secret_state.api_key_claude = [];
            const { connectionManager } = SillyTavern.getContext().extensionSettings;
            connectionManager.profiles.push(
                { id: 'text-id', mode: 'tc', name: 'Text', api: 'koboldcpp', description: 'Local' },
                { id: 'groq-id', mode: 'cc', name: 'No key', api: 'groq', model: 'x', description: 'Groq' },
                { id: 'proxy-id', mode: 'cc', name: 'Lost proxy', api: 'openai', model: 'x', proxy: 'Deleted', description: 'Proxy' },
            );
            connectionManager.profiles.find(x => x.name === 'Story').candidates.push(...['text-id', 'groq-id', 'proxy-id'].map(profileId => ({ profileId, description: '' })));
        });
        const result = JSON.parse(await run(page, '/route-test'));
        expect(asked, 'a test sends nothing').toHaveLength(0);
        expect(result).toMatchObject({ name: 'Story', asked: false, needsRequest: false, selection: null });
        expect(Object.fromEntries(result.candidates.map(x => [x.name, x.reason]))).toEqual({
            Fast: undefined,
            Quality: 'The API key of this connection no longer exists.',
            Text: 'Only Chat Completion connections can be used here.',
            'No key': 'No API key saved for this connection.',
            'Lost proxy': 'The proxy "Deleted" does not exist.',
        });
        expect(result.candidates[0].capabilities).toEqual({ source: 'openai', model: 'gpt-4o-mini', preset: 'Fast preset', contextTokens: 16000, responseTokens: 111, streaming: true, tools: false, media: { image: true, video: false, audio: false } });
        expect(JSON.stringify(result)).not.toMatch(/openai-key|proxy\.example|proxy-password/);

        await send(page, 'Hello.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        expect(asked, 'one option needs no decision').toHaveLength(0);
        expect((await getLast(page)).extra.route.reason).toBe('only_option');
    });

    test('a proxy belongs to its own connection', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        const answers = ['Fast', 'Quality'];
        const asked = await mockDecisionServer(page, () => choose(answers[asked.length - 1]));
        await page.evaluate(async () => {
            const { oai_settings } = await import('./scripts/openai.js');
            Object.assign(oai_settings, { reverse_proxy: 'https://selected.example/v1', proxy_password: 'selected-password' });
            const { getStringHash } = await import('./scripts/utils.js');
            SillyTavern.getContext().accountStorage.setItem(`Proxy_SkipConfirm_${getStringHash('https://proxy.example/v1')}`, 'true');
            SillyTavern.getContext().extensionSettings.connectionManager.profiles.find(x => x.id === 'quality-id').proxy = 'My proxy';
        });
        for (const count of [3, 5]) {
            await send(page, 'Hello.');
            await expect.poll(async () => (await getTexts(page)).length).toBe(count);
            await isIdle(page);
        }
        expect(written[0]).not.toHaveProperty('reverse_proxy');
        expect(written[1]).toMatchObject({ reverse_proxy: 'https://proxy.example/v1', proxy_password: 'proxy-password' });
    });

    test('the regex scripts and the reasoning format of the profile are used', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => '<thought>She hesitates.</thought>A grey sky.');
        await createProfiles(page);
        const answers = ['Quality', 'Fast'];
        const asked = await mockDecisionServer(page, () => choose(answers[asked.length - 1]));
        await page.evaluate(async () => {
            const { openai_settings, openai_setting_names } = await import('./scripts/openai.js');
            const { reasoning_templates } = await import('./scripts/reasoning.js');
            const { extensionSettings, powerUserSettings } = SillyTavern.getContext();
            reasoning_templates.push({ name: 'Thought', prefix: '<thought>', suffix: '</thought>', separator: '' });
            powerUserSettings.reasoning.auto_parse = true;
            const script = { id: 'r', scriptName: 'Color', findRegex: '/grey/g', replaceString: 'red', trimStrings: [], placement: [2], disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: null, maxDepth: null };
            openai_settings[openai_setting_names['Quality preset']].extensions = { regex_scripts: [script] };
            extensionSettings.preset_allowed_regex = { openai: ['Quality preset'] };
            extensionSettings.connectionManager.profiles.find(x => x.id === 'quality-id')['reasoning-template'] = 'Thought';
        });
        await send(page, 'Look outside.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        await isIdle(page);
        expect(await getLast(page)).toMatchObject({ mes: 'A red sky.', extra: { reasoning: 'She hesitates.' } });

        await send(page, 'And now?');
        await expect.poll(async () => (await getTexts(page)).length).toBe(5);
        expect((await getLast(page)).mes, 'the other profile has neither').toBe('<thought>She hesitates.</thought>A grey sky.');
        expect(written).toHaveLength(2);
    });

    test('connecting with a proxy still checks and sends the proxy of the selected connection', async ({ page }) => {
        const bodies = [];
        await page.route('**/api/backends/chat-completions/status', route => {
            bodies.push(route.request().postDataJSON());
            return route.fulfill({ json: { data: [] } });
        });
        await page.evaluate(async () => {
            const { oai_settings } = await import('./scripts/openai.js');
            const { changeMainAPI } = await import('./script.js');
            const { getStringHash } = await import('./scripts/utils.js');
            $('#main_api').val('openai');
            changeMainAPI('openai');
            Object.assign(oai_settings, { chat_completion_source: 'openai', reverse_proxy: 'https://selected.example/v1', proxy_password: 'selected-password' });
            SillyTavern.getContext().accountStorage.setItem(`Proxy_SkipConfirm_${getStringHash('https://selected.example/v1')}`, 'true');
            document.getElementById('api_button_openai').click();
        });
        await expect.poll(() => bodies).toEqual([expect.objectContaining({ reverse_proxy: 'https://selected.example/v1' })]);
    });

    test('writes while another kind of API is selected and not connected', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        await mockDecisionServer(page, () => choose('Quality'));
        const kobold = [];
        await page.route('**/api/backends/kobold/generate', route => { kobold.push(1); return route.abort(); });
        const before = await page.evaluate(async () => {
            const { changeMainAPI, setOnlineStatus } = await import('./script.js');
            changeMainAPI('kobold');
            setOnlineStatus('no_connection');
            SillyTavern.getContext().powerUserSettings.instruct.enabled = true;
            return SillyTavern.getContext().mainApi;
        });
        for (const type of ['normal', 'continue', 'regenerate']) {
            await page.evaluate(async type => {
                const { Generate } = await import('./script.js');
                if (type === 'normal') document.getElementById('send_textarea').value = 'Hello.';
                await Generate(type);
            }, type);
            await isIdle(page);
        }
        expect(getWriters(written)).toEqual(Array(3).fill('claude-sonnet-4-5'));
        expect(written[0].messages.at(-1).content).toContain('Hello.');
        expect(JSON.stringify(written[0].messages)).toContain('QUALITY MAIN PROMPT');
        expect(kobold).toHaveLength(0);
        expect((await getLast(page)).extra).toMatchObject({ api: 'claude', model: 'claude-sonnet-4-5' });
        expect(await page.evaluate(() => SillyTavern.getContext().mainApi)).toBe(before);
    });

    test('classes choose the first connection that can be used', async ({ page }) => {
        await openCharacter(page);
        const written = await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        const asked = await mockDecisionServer(page, () => choose('Deep'));
        await page.evaluate(() => {
            const { profiles } = SillyTavern.getContext().extensionSettings.connectionManager;
            Object.assign(profiles.find(x => x.name === 'Story'), { classes: [
                { id: 'quick', name: 'Quick', description: 'Small talk', profileIds: ['fast-id'] },
                { id: 'deep', name: 'Deep', description: 'Big moments', profileIds: ['quality-id', 'fast-id'] },
            ] });
        });
        await send(page, 'Hello.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        expect(getWriters(written)).toEqual(['claude-sonnet-4-5']);
        expect(Object.values(asked[0].body.questions)[0].criteria).toEqual({ Quick: 'Small talk', Deep: 'Big moments' });
        expect((await getLast(page)).extra.route).toMatchObject({ profileId: 'quality-id', classId: 'deep' });
    });

    test('an image is only answered by a connection that can see it', async ({ page }) => {
        await openCharacter(page);
        await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        await page.evaluate(() => {
            const { chat, extensionSettings } = SillyTavern.getContext();
            chat.push({ name: 'User', is_user: true, mes: 'Look!', extra: { media: [{ type: 'image', url: '/img/ai4.png' }] } });
            extensionSettings.connectionManager.profiles.find(x => x.id === 'fast-id').model = 'gpt-3.5-turbo';
            extensionSettings.connectionManager.profiles.push({ id: 'router-id', mode: 'cc', name: 'Unknown', api: 'openrouter', model: 'some/model', description: 'x' });
            extensionSettings.connectionManager.profiles.find(x => x.name === 'Story').candidates.push({ profileId: 'router-id', description: '' });
        });
        await page.evaluate(async () => { (await import('./scripts/secrets.js')).secret_state.api_key_openrouter = [{ id: 'r', value: '*', label: '', active: true }]; });
        const { candidates } = JSON.parse(await run(page, '/route-test'));
        expect(candidates.map(x => [x.name, x.eligible])).toEqual([['Fast', false], ['Quality', true], ['Unknown', false]]);
        expect(candidates[2].capabilities.media.image).toBeNull();
    });
});

test.describe('Adaptive writer in groups', () => {
    test('each character can have its own route, decided for each reply', async ({ page }) => {
        avatars = await createCharacters(page, [{ name: 'Barkeep', description: 'Barkeep.' }, { name: 'Mira', description: 'Mira.' }]);
        groups = [await page.evaluate(async members => {
            const { getCharacters, getRequestHeaders } = await import('./script.js');
            const { openGroupById } = await import('./scripts/group-chats.js');
            const response = await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name: 'Tavern', members, activation_strategy: 1 }) });
            const { id } = await response.json();
            await getCharacters();
            await openGroupById(id);
            return id;
        }, avatars)];
        const written = await mockWriter(page, () => 'Yes.');
        await createProfiles(page);
        const asked = await mockDecisionServer(page, () => choose('Fast'));
        await page.evaluate(async avatar => {
            const { getDecisionSettings } = await import('./scripts/extensions/decision-models/settings.js');
            getDecisionSettings().routing.characters[avatar] = 'off';
            SillyTavern.getContext().chat.splice(0);
        }, avatars[1]);
        await send(page, 'Hello all.');
        await expect.poll(async () => (await getTexts(page)).length).toBe(3);
        await isIdle(page);
        expect(getWriters(written)).toEqual(['gpt-4o-mini', 'writer-test-model']);
        expect(asked).toHaveLength(1);
        expect(asked[0].body.state.task).toContain('Barkeep');
    });
});
