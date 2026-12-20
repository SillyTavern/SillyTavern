import { expect, test } from '@playwright/test';
import { startMockServer } from '../benchmarks/decisions/mock-server.js';
import { DECISION_URL, mockDecisionServer, run, setupDecisions } from './decision-test-utils.js';

test.beforeEach(setupDecisions);

test('asks the default decision profile and returns typed answers', async ({ page }) => {
    const requests = await mockDecisionServer(page, question => ({
        noul: { type: 'noul', noul: 0.9 },
        choice: { type: 'choice', choice: 'uneasy', confidence: 0.8, probabilities: { happy: 0.1, uneasy: 0.9 } },
        score: { type: 'score', score: 1.6, confidence: 0.5 },
    })[question.type]);

    const result = await page.evaluate(() => SillyTavern.getContext().decisions.evaluate({
        state: { lastMessage: 'Mira forces a smile.' },
        questions: {
            moved: { type: 'boolean', instruction: 'Did they move?' },
            expression: { type: 'choice', instruction: 'Which expression?', options: ['happy', { id: 'nervous-1.png', label: 'uneasy' }] },
            tension: { type: 'score', instruction: 'How tense?', levels: ['calm', 'uneasy', 'crisis'] },
        },
    }));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: DECISION_URL, auth: { mode: 'bearer', optional: true }, body: { model: 'jev-test', state: { lastMessage: 'Mira forces a smile.' } } });
    expect(result.status).toBe('complete');
    expect(result.answers.moved).toMatchObject({ value: true, probability: 0.9 });
    expect(result.answers.expression).toMatchObject({ value: 'nervous-1.png', confidence: 0.8 });
    expect(result.answers.tension).toMatchObject({ value: 1.6, level: 2, label: 'crisis' });
    expect(result).toMatchObject({ requests: 1, usage: { inputTokens: 50, outputTokens: 3 }, profile: { name: 'Jev', kind: 'decision' } });
});

test('a local server without a key answers through the SillyTavern server', async ({ page }) => {
    const server = await startMockServer({ baseDelay: 0, tokenDelay: 0 });
    try {
        expect(await run(page, `/profile-save kind=decision url=${server.url} model=mock Local`)).toBe('Local');
        expect(await run(page, '/decide profile=Local instruction="YES, is it?" text')).toBe('true');
        expect(await run(page, '/decide profile=Local instruction="Who?" options=["Mira","Tom"] text')).toBe('Mira');
        expect(server.requests).toEqual([expect.objectContaining({ hasKey: false }), expect.objectContaining({ hasKey: false })]);
    } finally {
        await server.close();
    }
    expect(await run(page, '/decide quiet=true profile=Local instruction="YES, is it?" text'), 'no answer once it is gone').toBe('');
});

test('OpenAI decides with the key of its connection, and the profile only refers to it', async ({ page }) => {
    const requests = [];
    await page.route('**/api/provider-request/send', async route => {
        requests.push(route.request().postDataJSON());
        const answers = [{ type: 'predicate', name: 'q0', probability: 0.9 }, { type: 'refusal', name: 'q1' }];
        await route.fulfill({ status: 200, headers: { 'X-Provider-Status': '200', 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'gpt-6-luna', answers, usage: { input_tokens: 40, output_tokens: 0 } }) });
    });
    const setKeys = keys => page.evaluate(async keys => {
        const { secret_state } = await import('./scripts/secrets.js');
        if (keys) secret_state.api_key_openai = keys;
        else delete secret_state.api_key_openai;
    }, keys);
    const ask = () => page.evaluate(() => SillyTavern.getContext().decisions.evaluate({ state: 'Rain falls.', questions: { rain: { type: 'boolean', instruction: 'Is it raining?' }, snow: { type: 'boolean', instruction: 'Is it snowing?' } } }));

    expect(await run(page, '/profile-save kind=decision protocol=openai model=gpt-6-luna Luna | /decision-profile Luna')).toBe('Luna');
    await setKeys(null);
    expect((await ask()).error).toEqual({ code: 'auth', message: 'No API key is saved for api.openai.com.' });
    expect(requests).toHaveLength(0);

    await setKeys([{ id: 'chat-key', value: '****', label: 'Chat', active: true }, { id: 'decision-key', value: '****', label: 'Decisions', active: false }]);
    expect(await ask()).toMatchObject({ status: 'partial', model: 'gpt-6-luna', answers: { rain: { value: true, probability: 0.9 }, snow: { status: 'error', error: { code: 'refused' } } } });
    expect(requests[0]).toMatchObject({ url: 'https://api.openai.com/v1/decisions', auth: { optional: false }, body: { model: 'gpt-6-luna', input: 'Rain falls.' } });
    expect(requests[0].secretId).toBeUndefined();

    await run(page, '/profile-save data={"secret-id":"decision-key"} Luna');
    await ask();
    expect(requests[1].secretId).toBe('decision-key');

    await setKeys([{ id: 'chat-key', value: '****', label: 'Chat', active: true }]);
    expect((await ask()).error).toMatchObject({ code: 'auth' });
    expect(requests, 'another key is not used instead').toHaveLength(2);
});

test('a failing server gives an error for each question, never a no', async ({ page }) => {
    await page.route('**/api/provider-request/send', route => route.fulfill({ status: 401, headers: { 'X-Provider-Status': '401' }, body: '{"error":"bad key sk-123"}' }));
    const result = await page.evaluate(() => SillyTavern.getContext().decisions.evaluate({ state: 'x', questions: { a: { type: 'boolean', instruction: 'Is it?' } } }));
    expect(result).toMatchObject({ status: 'failed', error: { code: 'auth' }, answers: { a: { status: 'error' } } });
    expect(JSON.stringify(result)).not.toContain('sk-123');
    expect(result.answers.a).not.toHaveProperty('value');
    expect(await run(page, '/decide quiet=true instruction="Is it?" text')).toBe('');
});

test('never falls back to the active connection', async ({ page }) => {
    const requests = [];
    await page.route('**/api/backends/**/generate', route => { requests.push(route.request().url()); return route.abort(); });
    await run(page, '/decision-profile <None>');
    const result = await page.evaluate(() => SillyTavern.getContext().decisions.evaluate({ state: 'x', questions: { a: { type: 'boolean', instruction: 'Is it?' } } }));
    expect(result.error.code).toBe('no_profile');
    expect(requests).toHaveLength(0);
});

test('a chat model answers through its own profile without changing the active connection', async ({ page }) => {
    const bodies = [];
    await page.route('**/api/backends/chat-completions/generate', async route => {
        bodies.push(route.request().postDataJSON());
        await route.fulfill({ json: { choices: [{ message: { content: '{"q0":"yes","q1":"unknown"}' } }], usage: { prompt_tokens: 80, completion_tokens: 6 } } });
    });
    const { result, before, after } = await page.evaluate(async () => {
        const context = SillyTavern.getContext();
        context.extensionSettings.connectionManager.profiles.push({ id: 'writer', mode: 'cc', name: 'Small model', api: 'openai', model: 'decider-model' });
        const read = () => JSON.stringify([context.mainApi, context.chatCompletionSettings, context.extensionSettings.connectionManager.selectedProfile]);
        const before = read();
        const result = await context.decisions.evaluate({ profileId: 'writer', state: 'The door opens.', questions: { open: { type: 'boolean', instruction: 'Is it open?' }, who: { type: 'choice', instruction: 'Who?', options: ['Mira', 'Tom'], allowUnknown: true } } });
        return { result, before, after: read() };
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: 'decider-model', chat_completion_source: 'openai', stream: false });
    expect(bodies[0].json_schema.value.properties.q1.enum).toEqual(['Mira', 'Tom', 'unknown']);
    expect(result.answers.open).toEqual({ type: 'boolean', status: 'ok', value: true });
    expect(result.answers.who).toEqual({ type: 'choice', status: 'unknown' });
    expect(result.usage).toEqual({ inputTokens: 80, outputTokens: 6 });
    expect(after).toBe(before);
});

test('a new OpenAI model gets the token limit under the name it accepts, also without a preset', async ({ page }) => {
    const bodies = [];
    await page.route('**/api/backends/chat-completions/generate', async route => {
        bodies.push(route.request().postDataJSON());
        await route.fulfill({ json: { choices: [{ message: { content: '{"q0":"yes"}' } }] } });
    });
    await page.evaluate(async () => {
        const context = SillyTavern.getContext();
        context.extensionSettings.connectionManager.profiles.push({ id: 'new', mode: 'cc', name: 'New', api: 'openai', model: 'gpt-6-luna' }, { id: 'old', mode: 'cc', name: 'Old', api: 'openai', model: 'gpt-4o-mini' });
        for (const profileId of ['new', 'old']) await context.decisions.evaluate({ profileId, state: 'x', questions: { a: { type: 'boolean', instruction: 'Is it?' } } });
    });
    expect(bodies[0].max_completion_tokens).toBeGreaterThan(1000);
    expect(bodies[0]).not.toHaveProperty('max_tokens');
    expect(bodies[1].max_tokens).toBeGreaterThan(1000);
    expect(bodies[1]).not.toHaveProperty('max_completion_tokens');
});

test('cancelling stops the request and reports it', async ({ page }) => {
    await page.route('**/api/provider-request/send', () => { /* never answers */ });
    const result = await page.evaluate(() => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 100);
        return SillyTavern.getContext().decisions.evaluate({ state: 'x', questions: { a: { type: 'boolean', instruction: 'Is it?' } }, signal: controller.signal });
    });
    expect(result).toMatchObject({ status: 'cancelled', answers: { a: { status: 'cancelled' } } });
});

test.describe('scripts', () => {
    test('return the answer, or an object with everything', async ({ page }) => {
        await mockDecisionServer(page, question => question.type === 'choice'
            ? { type: 'choice', choice: 'combat', confidence: 0.9 }
            : question.type === 'score' ? { type: 'score', score: 2, confidence: 1 } : { type: 'noul', noul: 0.2 });
        expect(await run(page, '/decide instruction="Moved?" The door is closed.')).toBe('false');
        expect(await run(page, '/decide options=["combat","travel"] instruction="What?" Swords clash.')).toBe('combat');
        expect(await run(page, '/decide levels=["calm","tense","crisis"] instruction="How tense?" Swords clash.')).toBe('2');
        expect(await run(page, '/decide threshold=0.1 instruction="Moved?" The door is closed.')).toBe('true');
        expect(JSON.parse(await run(page, '/decide questions={"a":{"type":"boolean","instruction":"A?"},"b":{"type":"choice","instruction":"B?","options":["combat","x"]}} Text'))).toEqual({ a: false, b: 'combat' });
        const object = JSON.parse(await run(page, '/decide return=object instruction="Moved?" Text'));
        expect(object).toMatchObject({ status: 'complete', answer: { value: false, probability: 0.2 } });
    });

    test('the answer picks a branch the author wrote, and nothing else', async ({ page }) => {
        // Both the story and the model try to get a command into the script.
        await mockDecisionServer(page, () => ({ type: 'choice', choice: '/setglobalvar key=hacked yes', confidence: 1 }));
        const script = '/decide quiet=true options=["combat","travel"] instruction="What?" | /if left={{pipe}} rule=eq right=combat {: /setglobalvar key=branch combat :}';
        await page.evaluate(() => { delete SillyTavern.getContext().extensionSettings.variables.global.hacked; });
        await run(page, `/pass "| /setglobalvar key=hacked yes |" | ${script}`);
        expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.variables.global)).not.toHaveProperty('hacked');
        expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.variables.global)).not.toHaveProperty('branch');
    });
});

test.describe('profiles', () => {
    test('only profiles that write can be the active connection', async ({ page }) => {
        await page.evaluate(() => SillyTavern.getContext().extensionSettings.connectionManager.profiles.push({ id: 'w', mode: 'cc', name: 'Writer', api: 'openai', model: 'a' }));
        expect(JSON.parse(await run(page, '/profile-list'))).toEqual(['Writer']);
        expect(JSON.parse(await run(page, '/profile-list kind=decision'))).toEqual(['Jev']);
        expect(await run(page, '/profile await=false Jev')).not.toBe('Jev');
        const list = await page.evaluate(() => SillyTavern.getContext().connectionProfiles.list());
        expect(list.map(x => [x.name, x.kind, x.canWrite])).toEqual([['Jev', 'decision', false], ['Writer', 'completion', true]]);
        expect(JSON.stringify(list)).not.toContain('decisions.example');
    });

    test('keep the id when renamed, and get a new one when copied', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { connectionProfiles } = SillyTavern.getContext();
            const [{ id }] = connectionProfiles.list();
            const renamed = await connectionProfiles.save({ id, name: 'Judge' });
            const copy = await connectionProfiles.duplicate(id);
            await connectionProfiles.setDescription(copy.id, 'Other');
            const exported = connectionProfiles.export([id]);
            const imported = await connectionProfiles.import(exported);
            return { id, renamed, copy, names: connectionProfiles.list().map(x => [x.name, x.description]), importedId: imported.profiles[0].id };
        });
        expect(result.renamed).toMatchObject({ id: result.id, name: 'Judge' });
        expect(result.copy.id).not.toBe(result.id);
        expect(result.importedId).not.toBe(result.id);
        expect(result.names.map(x => x[1])).toEqual(expect.arrayContaining(['Fast decisions', 'Other']));
        expect(new Set(result.names.map(x => x[0])).size).toBe(3);
    });

    test('a script chooses one by description, and only of those it named', async ({ page }) => {
        const requests = await mockDecisionServer(page, () => ({ type: 'choice', choice: 'Quality', confidence: 0.9 }));
        await page.evaluate(() => SillyTavern.getContext().extensionSettings.connectionManager.profiles.push(
            { id: 'f', mode: 'cc', name: 'Fast', api: 'openai', description: 'Small talk' },
            { id: 'q', mode: 'cc', name: 'Quality', api: 'openai', description: 'Big scenes' },
        ));
        expect(await run(page, '/decide-profile candidates=["Fast",{"profileId":"Quality","description":"Only climaxes"},"Jev","Gone"] The last fight begins.')).toBe('q');
        expect(requests[0].body.questions.q0.criteria).toEqual({ Fast: 'Small talk', Quality: 'Only climaxes' });
        expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.connectionManager.selectedProfile)).toBeNull();
        expect(await run(page, '/profile-description profile=Quality')).toBe('Big scenes');
    });
});
