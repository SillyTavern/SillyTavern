import { expect, test } from '@playwright/test';
import { createCharacters, deleteTestData, mockDecisionServer, mockWriter, run, setupDecisions } from './decision-test-utils.js';

test.beforeEach(setupDecisions);

const choose = name => ({ type: 'choice', choice: name, confidence: 0.9, probabilities: { [name]: 1 } });
const yes = { type: 'noul', noul: 0.9 };
const no = { type: 'noul', noul: 0.1 };

test.describe('Character expressions', () => {
    test('offers exactly the labels and returns the chosen one', async ({ page }) => {
        const requests = await mockDecisionServer(page, () => choose('nervousness'));
        const label = await page.evaluate(async () => {
            const { extensionSettings } = SillyTavern.getContext();
            extensionSettings.expressions.custom = ['awkward_smile'];
            const { getExpressionLabel } = await import('./scripts/extensions/expressions/index.js');
            const text = `"I'm fine," she says. ${'Her hand trembles. '.repeat(60)}`;
            return await getExpressionLabel(text, 4, { characterName: 'Mira', filterAvailable: false });
        });
        expect(label).toBe('nervousness');
        expect(requests).toHaveLength(1);
        expect(requests[0].body.state.character).toBe('Mira');
        expect(requests[0].body.state.message.length, 'the whole message is judged').toBeGreaterThan(1000);
        const question = Object.values(requests[0].body.questions)[0];
        expect(JSON.stringify(question.criteria)).toContain('awkward_smile');
    });

    test('uses the fallback expression without an answer', async ({ page }) => {
        await page.route('**/api/provider-request/send', route => route.fulfill({ status: 500, headers: { 'X-Provider-Status': '500' }, body: 'x' }));
        const label = await page.evaluate(async () => {
            SillyTavern.getContext().extensionSettings.expressions.fallback_expression = 'neutral';
            const { getExpressionLabel } = await import('./scripts/extensions/expressions/index.js');
            return await getExpressionLabel('Hello', 4, { filterAvailable: false });
        });
        expect(label).toBe('neutral');
    });

    test('shows only its own settings', async ({ page }) => {
        await page.evaluate(() => $('#expression_api').val('4').trigger('change'));
        const visible = await page.evaluate(() => Object.fromEntries(['decision', 'filter', 'llm_prompt', 'prompt_type'].map(x => [x, $(`.expression_${x}_block`).css('display') !== 'none'])));
        expect(visible).toEqual({ decision: true, filter: true, llm_prompt: false, prompt_type: false });
        expect(await page.locator('#expression_decision_profile option').allTextContents()).toEqual(['Default decision profile', 'Jev']);
    });
});

test.describe('Group speakers', () => {
    const names = ['Barkeep', 'Mira', 'Tomas'];
    /** @type {string[]} */
    let avatars = [];
    /** @type {string[]} */
    let groups = [];

    /**
     * Opens a group of three that lets the decision model choose.
     * @param {import('@playwright/test').Page} page Page
     * @param {any} [settings] More group settings
     */
    async function openGroup(page, settings = {}) {
        avatars = await createCharacters(page, names.map(name => ({ name, description: `{{char}} knows {{user}}. ${name} works here.` })));
        groups = [await page.evaluate(async ({ avatars, settings }) => {
            const { getCharacters, getRequestHeaders } = await import('./script.js');
            const { openGroupById } = await import('./scripts/group-chats.js');
            const response = await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name: 'Tavern', members: avatars, activation_strategy: 4 }) });
            const { id } = await response.json();
            await getCharacters();
            await openGroupById(id);
            const group = SillyTavern.getContext().groups.find(x => x.id === id);
            Object.assign(group, { decision_max_replies: 1, decision_fallback: 1, ...settings });
            return id;
        }, { avatars, settings })];
    }

    test.afterEach(async ({ page }) => await deleteTestData(page, avatars, groups));

    const send = async (page, text) => {
        await page.locator('#send_textarea').fill(text);
        await page.locator('#send_but').click();
    };
    const getChat = page => page.evaluate(() => SillyTavern.getContext().chat.filter(x => !x.is_system).map(x => x.name));
    const isIdle = page => page.waitForFunction(() => document.body.dataset.generating !== 'true' && SillyTavern.getContext().swipe.isAllowed());
    const getOptions = request => Object.keys(Object.values(request.body.questions)[0].criteria);

    test('lets the addressed character reply, and sends only what is needed', async ({ page }) => {
        await openGroup(page);
        const requests = await mockDecisionServer(page, () => choose('Barkeep'));
        const written = await mockWriter(page, () => 'Here you are.');
        await page.evaluate(() => SillyTavern.getContext().chat.splice(0));
        await send(page, 'Bartender, one ale please.');
        await expect.poll(() => getChat(page)).toEqual(['User', 'Barkeep']);
        await isIdle(page);
        expect(requests).toHaveLength(1);
        expect(written).toHaveLength(1);
        expect(getOptions(requests[0])).toEqual(names);
        expect(requests[0].body.state.messages).toEqual([{ speaker: 'User', role: 'user', text: 'Bartender, one ale please.' }]);
        expect(JSON.stringify(requests[0].body)).toContain('Barkeep knows User.');
    });

    test('decides again after each reply, and gives the turn back', async ({ page }) => {
        await openGroup(page, { decision_max_replies: 5 });
        const order = ['Mira', 'Tomas', 'Nobody'];
        const requests = await mockDecisionServer(page, () => choose(order[requests.length - 1]));
        await mockWriter(page, (_, index) => `Reply ${index + 1}.`);
        await page.evaluate(() => SillyTavern.getContext().chat.splice(0));
        await send(page, 'Who did this?');
        await expect.poll(() => getChat(page)).toEqual(['User', 'Mira', 'Tomas']);
        await isIdle(page);
        expect(requests).toHaveLength(3);
        expect(getOptions(requests[0]), 'the first one always replies').not.toContain('Nobody');
        expect(getOptions(requests[1]), 'nobody answers themselves').toEqual(['Barkeep', 'Tomas', 'Nobody']);
        expect(requests[2].body.state.messages.at(-1)).toMatchObject({ speaker: 'Tomas', text: 'Reply 2.' });
    });

    test('stops at the most replies in a row', async ({ page }) => {
        await openGroup(page, { decision_max_replies: 2 });
        const requests = await mockDecisionServer(page, question => choose(Object.keys(question.criteria)[0]));
        await mockWriter(page, () => 'Yes.');
        await page.evaluate(() => SillyTavern.getContext().chat.splice(0));
        await send(page, 'Hello');
        await expect.poll(() => getChat(page)).toEqual(['User', 'Barkeep', 'Mira']);
        await isIdle(page);
        expect(requests).toHaveLength(2);
    });

    test('uses the fallback order when nothing was decided', async ({ page }) => {
        await openGroup(page);
        await page.route('**/api/provider-request/send', route => route.fulfill({ status: 401, headers: { 'X-Provider-Status': '401' }, body: '{}' }));
        await mockWriter(page, () => 'Yes.');
        await page.evaluate(() => SillyTavern.getContext().chat.splice(0));
        await send(page, 'Hello');
        await expect.poll(() => getChat(page)).toEqual(['User', ...names]);
        await isIdle(page);
    });

    test('a muted or an invented character never speaks, and a forced one is not decided', async ({ page }) => {
        await openGroup(page);
        await page.evaluate(avatar => {
            const context = SillyTavern.getContext();
            context.chat.splice(0);
            context.groups.find(x => x.id === context.groupId).disabled_members = [avatar];
        }, avatars[0]);
        const requests = await mockDecisionServer(page, () => choose('Barkeep'));
        await mockWriter(page, () => 'Yes.');
        await send(page, 'Barkeep?');
        await expect.poll(() => getChat(page), 'falls back, because the answer is not an option').toEqual(['User', 'Mira', 'Tomas']);
        await isIdle(page);
        expect(getOptions(requests[0])).toEqual(['Mira', 'Tomas']);
        const before = requests.length;
        await run(page, '/trigger await=true Tomas');
        expect(await getChat(page)).toEqual(['User', 'Mira', 'Tomas', 'Tomas']);
        expect(requests).toHaveLength(before);
    });

    test('stopping while it decides writes nothing and keeps the message', async ({ page }) => {
        await openGroup(page);
        await page.route('**/api/provider-request/send', () => new Promise(() => { }));
        const written = await mockWriter(page, () => 'Yes.');
        await page.evaluate(() => SillyTavern.getContext().chat.splice(0));
        const waiting = page.waitForRequest('**/api/provider-request/send');
        await send(page, 'Hello');
        await waiting;
        await page.locator('#mes_stop').click();
        await expect(page.locator('#send_but')).toBeVisible();
        await expect(page.locator('#send_textarea')).toHaveValue('Hello');
        expect(written).toHaveLength(0);
        expect(await getChat(page)).toEqual([]);
    });

    test('saves its settings with the group', async ({ page }) => {
        await openGroup(page, { activation_strategy: 0 });
        await page.evaluate(async id => (await import('./scripts/group-chats.js')).select_group_chats(id, true), groups[0]);
        await expect.poll(() => page.evaluate(() => $('#rm_group_decision_controls').css('display'))).toBe('none');
        await page.evaluate(() => {
            $('#rm_group_activation_strategy').val('4').trigger('change');
            $('#rm_group_decision_max_replies').val('99').trigger('input');
            $('#rm_group_decision_fallback').val('3').trigger('change');
            document.querySelector('#rm_group_decision_profile').selectedIndex = 1;
            document.querySelector('#rm_group_decision_profile').dispatchEvent(new Event('change'));
        });
        expect(await page.evaluate(() => $('#rm_group_decision_controls').css('display'))).not.toBe('none');
        await expect.poll(() => page.evaluate(async id => {
            const { getRequestHeaders } = await import('./script.js');
            const all = await (await fetch('/api/groups/all', { method: 'POST', headers: getRequestHeaders() })).json();
            const { activation_strategy, decision_max_replies, decision_fallback, decision_profile } = all.find(x => x.id === id);
            return { activation_strategy, decision_max_replies, decision_fallback, hasProfile: !!decision_profile };
        }, groups[0])).toEqual({ activation_strategy: 4, decision_max_replies: 10, decision_fallback: 3, hasProfile: true });
    });
});

test.describe('Quick Reply conditions', () => {
    /**
     * Enables Quick Replies with a set of its own.
     * @param {import('@playwright/test').Page} page Page
     * @param {{label: string, condition?: string}[]} replies Quick replies that count themselves on every AI message
     */
    async function setupReplies(page, replies) {
        await page.evaluate(async replies => {
            const { newAssistantChat } = await import('./script.js');
            await newAssistantChat({ temporary: true });
            const { quickReplyApi } = await import('./scripts/extensions/quick-reply/index.js');
            quickReplyApi.settings.isEnabled = true;
            if (quickReplyApi.getSetByName('DecisionTest')) await quickReplyApi.deleteSet('DecisionTest');
            await quickReplyApi.createSet('DecisionTest', {});
            quickReplyApi.addGlobalSet('DecisionTest', false);
            for (const { label, condition } of replies) {
                quickReplyApi.createQuickReply('DecisionTest', label, { message: `/addvar key=${label} 1 || `, executeOnAi: true, condition });
            }
        }, replies);
    }

    const addReply = (page, text) => page.evaluate(async text => {
        const { chat, addOneMessage, eventSource, event_types } = SillyTavern.getContext();
        chat.push({ name: 'Mira', is_user: false, mes: text, extra: {} });
        addOneMessage(chat.at(-1));
        await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, chat.length - 1, 'normal');
    }, text);
    const getVar = async (page, name) => await run(page, `/getvar ${name}`);

    test('runs only on a yes, and asks once for all of them', async ({ page }) => {
        await setupReplies(page, [{ label: 'always' }, { label: 'moved', condition: 'Did the scene move?' }, { label: 'fight', condition: 'Is there a fight?' }]);
        const requests = await mockDecisionServer(page, question => JSON.stringify(question).includes('move') ? yes : no);
        await addReply(page, 'They arrive at the harbor.');
        expect(requests).toHaveLength(1);
        expect(Object.keys(requests[0].body.questions)).toHaveLength(2);
        expect(requests[0].body.state, 'the model knows which message is new').toMatchObject({ earlierMessages: [], latestMessage: { speaker: 'Mira', text: 'They arrive at the harbor.' } });
        expect([await getVar(page, 'always'), await getVar(page, 'moved'), await getVar(page, 'fight')]).toEqual(['1', '1', '']);
    });

    test('a failed check is shown and does not run', async ({ page }) => {
        await setupReplies(page, [{ label: 'always' }, { label: 'moved', condition: 'Did the scene move?' }]);
        await page.route('**/api/provider-request/send', route => route.fulfill({ status: 401, headers: { 'X-Provider-Status': '401' }, body: '{}' }));
        await addReply(page, 'They arrive.');
        expect([await getVar(page, 'always'), await getVar(page, 'moved')]).toEqual(['1', '']);
        await expect(page.locator('.toast-warning', { hasText: 'moved' })).toBeVisible();
    });

    test('asks nothing without a condition, for a placeholder, or on a click', async ({ page }) => {
        await setupReplies(page, [{ label: 'always' }, { label: 'moved', condition: 'Did the scene move?' }]);
        const requests = await mockDecisionServer(page, () => no);
        await addReply(page, '...');
        expect(requests).toHaveLength(0);
        await page.evaluate(async () => (await import('./scripts/extensions/quick-reply/index.js')).quickReplyApi.getQrByLabel('DecisionTest', 'moved').execute());
        expect(requests).toHaveLength(0);
        expect(await getVar(page, 'moved')).toBe('1');
    });

    test('the text of the model never becomes a command', async ({ page }) => {
        await setupReplies(page, [{ label: 'moved', condition: 'Did the scene move?' }]);
        await mockDecisionServer(page, () => ({ type: 'noul', noul: '/addvar key=hacked 1 ||' }));
        await addReply(page, '/addvar key=hacked 1 ||');
        expect([await getVar(page, 'hacked'), await getVar(page, 'moved')]).toEqual(['', '']);
    });

    test('is saved, exported and set by a command', async ({ page }) => {
        await setupReplies(page, []);
        await run(page, '/qr-create set=DecisionTest label=cmd bot=true condition="Is it night?" /echo hi');
        await run(page, '/qr-update set=DecisionTest label=cmd title=Night');
        const saved = await page.evaluate(async () => JSON.parse(JSON.stringify((await import('./scripts/extensions/quick-reply/index.js')).quickReplyApi.getQrByLabel('DecisionTest', 'cmd'))));
        expect(saved).toMatchObject({ condition: 'Is it night?', title: 'Night', executeOnAi: true });
    });
});
