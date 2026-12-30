import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';
import { TOKEN_COUNT_BATCH_SIZE } from '../../public/scripts/constants.js';

test.beforeEach(testSetup.awaitST);

test('counts only the final text of each merged system segment', async ({ page }) => {
    const requests = [];
    await page.route('**/api/tokenizers/openai/count?*', async route => {
        const messages = route.request().postDataJSON();
        for (const message of messages) {
            if (message.content?.startsWith('Merge ') && message.content.includes('\n')) requests.push(message);
        }
        await route.continue();
    });

    const result = await page.evaluate(async () => {
        const { ChatCompletion, Message, oai_settings } = await import('./scripts/openai.js');
        const { countTokensOpenAIAsync } = await import('./scripts/tokenizers.js');
        Object.assign(oai_settings, { chat_completion_source: 'openai', openai_model: 'gpt-4o' });
        const completion = new ChatCompletion();
        const add = async (content, id, name) => completion.getMessages().add(await Message.createAsync('system', content, id, { name }));
        await add('Merge A', 'first');
        await add('Merge B', 'second');
        await add('', 'empty');
        await add('Merge C', 'third');
        await add('Merge narrator', 'named', 'example_user');
        await add('Merge D', 'fourth');
        await add('Merge E', 'fifth');
        await add('Merge F', 'sixth');
        for (const id of ['newChat', 'newMainChat', 'groupNudge']) {
            await add(id, id);
            await add('After ' + id, 'after');
        }
        await completion.squashSystemMessages();
        const chat = completion.getChat();
        const counts = completion.getMessages().getCollection().map(message => message.getTokens());
        const expected = await Promise.all(chat.map(message => countTokensOpenAIAsync(message)));
        return { chat, counts, expected };
    });
    const segment = content => ({ role: 'system', content });
    const merged = [segment('Merge A\nMerge B\nMerge C'), segment('Merge D\nMerge E\nMerge F')];
    expect(result.chat).toEqual([
        merged[0], { ...segment('Merge narrator'), name: 'example_user' }, merged[1],
        segment('newChat'), segment('After newChat'), segment('newMainChat'), segment('After newMainChat'),
        segment('groupNudge'), segment('After groupNudge'),
    ]);
    expect(result.counts).toEqual(result.expected);
    expect(requests).toEqual(merged);
});

test('batches named example lines and keeps complete dialogues at a one-token cutoff', async ({ page }) => {
    const requests = [];
    await page.route('**/api/tokenizers/openai/count?*', async route => {
        const messages = route.request().postDataJSON();
        if (messages[0]?.content?.startsWith('Dialogue ')) requests.push(messages);
        await route.continue();
    });
    const examples = Array.from({ length: TOKEN_COUNT_BATCH_SIZE / 2 + 1 }, (_, i) => [
        { role: 'system', name: 'example_user', content: 'Dialogue ' + i + ' question' },
        { role: 'system', name: 'example_assistant', content: 'Dialogue ' + i + ' answer' },
    ]);
    const prepare = context => page.evaluate(async ({ examples, context }) => {
        const { prepareOpenAIMessages, promptManager, oai_settings } = await import('./scripts/openai.js');
        const { power_user } = await import('./scripts/power-user.js');
        power_user.pin_examples = false;
        Object.assign(oai_settings, {
            chat_completion_source: 'openai', openai_model: 'gpt-4o',
            openai_max_context: context, openai_max_tokens: 256, squash_system_messages: false,
            new_example_chat_prompt: 'Dialogue header',
        });
        const [chat] = await prepareOpenAIMessages({
            type: 'normal', messages: [{ role: 'user', content: 'Keep this message' }],
            messageExamples: examples, extensionPrompts: {}, name2: 'Alice',
            worldInfoBefore: '', worldInfoAfter: '', charDescription: '', scenario: '',
        }, false);
        return {
            lines: chat.filter(m => m.name?.startsWith('example_')),
            headers: chat.filter(m => m.content === 'Dialogue header').length,
            usage: promptManager.tokenUsage,
        };
    }, { examples, context });

    const full = await prepare(16000);
    const exact = full.usage + 256 + 3;
    expect(full.lines).toEqual(examples.flat());
    expect(full.headers).toBe(examples.length);
    expect(await prepare(exact)).toEqual(full);
    const short = await prepare(exact - 1);
    expect(short.lines).toEqual(examples.slice(0, -1).flat());
    expect(short.headers).toBe(examples.length - 1);
    expect(requests.filter(batch => batch[0].name)).toEqual([
        examples.flat().slice(0, TOKEN_COUNT_BATCH_SIZE),
        examples.flat().slice(TOKEN_COUNT_BATCH_SIZE),
    ]);
});

test('batches raw example blocks separately and retries failed batches only as individual messages', async ({ page }) => {
    const requests = [];
    await page.route('**/api/tokenizers/openai/count?*', async route => {
        const body = route.request().postDataJSON();
        if (!body[0]?.content?.includes('ExampleProbe')) return route.continue();
        requests.push(body);
        if (body.length > 1) return route.fulfill({ json: { estimated: true } });
        await route.continue();
    });
    const result = await page.evaluate(async () => {
        const st = await import('./script.js');
        const { oai_settings, promptManager } = await import('./scripts/openai.js');
        const { cancelDebounce } = await import('./scripts/utils.js');
        const { power_user } = await import('./scripts/power-user.js');
        if (st.main_api !== 'openai') st.changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'openai', openai_model: 'gpt-4o', openai_max_context: 16000, openai_max_tokens: 256 });
        st.setOnlineStatus('Valid');
        const body = new FormData();
        body.append('ch_name', 'ExampleTest');
        body.append('first_mes', 'Hello');
        const response = await fetch('/api/characters/create', {
            method: 'POST', headers: st.getRequestHeaders({ omitContentType: true }), body,
        });
        const avatar = await response.text();
        await st.getCharacters();
        await st.selectCharacterById(st.characters.findIndex(c => c.avatar === avatar));
        cancelDebounce(promptManager.renderDebounced);
        await promptManager.tryGenerate();
        cancelDebounce(promptManager.renderDebounced);
        Object.assign(power_user, { pin_examples: false, strip_examples: false });
        const blocks = Array.from({ length: 4 }, (_, i) => '<START>\n' + st.name1 + ': ExampleProbe ' + i + '\n');
        const prompts = [];
        const capture = (data, dry) => {
            if (dry) prompts.push(data.prompt.filter(m => m.content?.includes('ExampleProbe')));
        };
        const original = st.chat_metadata.mes_example;
        const before = JSON.stringify(st.chat);
        st.eventSource.on(st.event_types.GENERATE_AFTER_DATA, capture);
        try {
            st.chat_metadata.mes_example = blocks.join('');
            await st.Generate('normal', { automatic_trigger: true }, true);
            await st.Generate('normal', { automatic_trigger: true }, true);
        } finally {
            st.eventSource.removeListener(st.event_types.GENERATE_AFTER_DATA, capture);
            if (original === undefined) delete st.chat_metadata.mes_example;
            else st.chat_metadata.mes_example = original;
        }
        return { blocks, prompts, unchanged: before === JSON.stringify(st.chat) };
    });
    const raw = result.blocks.map(content => ({ content }));
    const named = raw.map((_, i) => ({ role: 'system', content: 'ExampleProbe ' + i, name: 'example_user' }));
    expect(result.unchanged).toBe(true);
    expect(result.prompts).toEqual([named, named]);
    expect(requests).toEqual([raw, ...raw.map(m => [m]), named, ...named.map(m => [m])]);
});
