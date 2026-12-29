import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Message token count after an edit', () => {
    test.beforeEach(async ({ page }) => {
        await page.route('**/api/settings/get', async route => {
            const response = await route.fetch();
            const data = await response.json();
            data.settings = JSON.stringify({ ...JSON.parse(data.settings), firstRun: false });
            await route.fulfill({ response, json: data });
        });
        await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
        await testSetup.awaitST({ page });
        await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    });

    async function openEditor(page, { enabled = true, autoSave = false, tokenCount = 999, isSystem = false } = {}) {
        const id = await page.evaluate(async ({ enabled, autoSave, tokenCount, isSystem }) => {
            const { addOneMessage, chat, messageEdit, newAssistantChat } = await import('./script.js');
            const { power_user } = await import('./scripts/power-user.js');
            Object.assign(power_user, { message_token_count_enabled: enabled, auto_save_msg_edits: autoSave });
            power_user.reasoning.auto_expand = true;
            await newAssistantChat({ temporary: true });
            const extra = { reasoning: 'Original reasoning', ...(tokenCount && { token_count: tokenCount }) };
            chat.push({
                name: 'Assistant', is_user: false, is_system: isSystem, mes: 'Original text', extra,
                swipe_id: 0, swipes: ['Original text'], swipe_info: [{ extra: structuredClone(extra) }],
            });
            addOneMessage(chat[chat.length - 1]);
            await messageEdit(chat.length - 1);
            return chat.length - 1;
        }, { enabled, autoSave, tokenCount, isSystem });
        return { id, message: page.locator(`#chat .mes[mesid="${id}"]`) };
    }

    const getCounts = (page, id) => page.evaluate(async id => {
        const { chat } = await import('./script.js');
        const { getTokenCountAsync } = await import('./scripts/tokenizers.js');
        const { extra, mes, swipe_info } = chat[id];
        return { stored: extra.token_count, swipe: swipe_info[0].extra.token_count, expected: await getTokenCountAsync((extra.reasoning || '') + mes, 0) };
    }, id);

    async function expectRecounted(page, id, message) {
        await expect(message.locator('.tokenCounterDisplay')).not.toHaveText(/^999t/);
        const { stored, swipe, expected } = await getCounts(page, id);
        expect(stored).toBe(expected);
        expect(swipe).toBe(expected);
        await expect(message.locator('.tokenCounterDisplay')).toHaveText(new RegExp(`^${expected}t`));
    }

    test('recounts an edited message', async ({ page }) => {
        const { id, message } = await openEditor(page);
        await message.locator('.edit_textarea').fill('A much longer text than the one that was here before');
        await message.locator('.mes_edit_done').click();
        await expect(message.locator('.mes_text')).toContainText('A much longer text');
        await expectRecounted(page, id, message);
    });

    test('recounts edited and deleted reasoning', async ({ page }) => {
        const { id, message } = await openEditor(page);
        await message.locator('.reasoning_edit_textarea').fill('Edited reasoning that is longer');
        await message.locator('.mes_reasoning_edit_done').dispatchEvent('click');
        await expectRecounted(page, id, message);
        const before = (await getCounts(page, id)).stored;

        await message.locator('.mes_reasoning_delete').dispatchEvent('click');
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect.poll(async () => (await getCounts(page, id)).stored).toBeLessThan(before);
        await expectRecounted(page, id, message);
    });

    test('recounts an auto-saved edit that is canceled', async ({ page }) => {
        const { id, message } = await openEditor(page, { autoSave: true });
        await message.locator('.edit_textarea').fill('Auto-saved text');
        await message.locator('.mes_edit_cancel').click();
        await expect(message.locator('.mes_text')).toHaveText('Auto-saved text');
        await expectRecounted(page, id, message);
    });

    for (const button of ['done', 'cancel']) {
        test(`recounts auto-saved reasoning that is closed with ${button}`, async ({ page }) => {
            const { id, message } = await openEditor(page, { autoSave: true });
            await message.locator('.mes_edit_cancel').click();
            await message.locator('.mes_reasoning_edit').dispatchEvent('click');
            await message.locator('.reasoning_edit_textarea').fill('Auto-saved reasoning that is longer');
            await message.locator(`.mes_reasoning_edit_${button}`).dispatchEvent('click');
            await expect(message.locator('.mes_reasoning')).toHaveText('Auto-saved reasoning that is longer');
            await expect.poll(async () => { const { stored, expected } = await getCounts(page, id); return stored === expected; }).toBe(true);
            await expectRecounted(page, id, message);
        });
    }

    test('recounts an edited copy', async ({ page }) => {
        const { id, message } = await openEditor(page);
        await message.locator('.edit_textarea').fill('Text of the copy');
        await message.locator('.mes_edit_copy').click();
        await page.locator('dialog[open] .popup-button-ok').click();
        const copy = page.locator(`#chat .mes[mesid="${id + 1}"]`);
        await expect(copy.locator('.mes_text')).toHaveText('Text of the copy');
        await expect.poll(async () => (await getCounts(page, id + 1)).stored).not.toBe(999);
        const { stored, expected } = await getCounts(page, id + 1);
        expect(stored).toBe(expected);
    });

    test('ignores a count that arrives after the text was changed again', async ({ page }) => {
        const { id } = await openEditor(page);
        const result = await page.evaluate(async id => {
            const { chat, updateMessageTokenCount } = await import('./script.js');
            chat[id].mes = 'The first text, which is the longest one of the two by far';
            const first = updateMessageTokenCount(chat[id]);
            chat[id].mes = 'Short';
            await first;
            return chat[id].extra.token_count;
        }, id);
        expect(result).toBe(999);
    });

    test('keeps a pending count on the edited swipe even when another has the same text', async ({ page }) => {
        const { id, message } = await openEditor(page);
        await message.locator('.mes_edit_cancel').click();
        const result = await page.evaluate(async id => {
            const { chat, syncMesToSwipe, syncSwipeToMes, updateMessageTokenCount } = await import('./script.js');
            const { getTokenCountAsync } = await import('./scripts/tokenizers.js');
            const mes = chat[id];
            mes.mes = 'Edited text';
            syncMesToSwipe(id);
            mes.swipes.push(mes.mes);
            mes.swipe_info.push({ extra: { ...mes.extra, token_count: 123 } });

            const count = updateMessageTokenCount(mes);
            syncSwipeToMes(id, 1);
            await count;
            const expected = await getTokenCountAsync(mes.extra.reasoning + mes.mes, 0);
            return { expected, visible: mes.extra.token_count, counts: mes.swipe_info.map(swipe => swipe.extra.token_count) };
        }, id);
        expect(result.counts).toEqual([result.expected, 123]);
        expect(result.visible).toBe(123);
    });

    test('saves edited reasoning on the swipe when the token count stays the same', async ({ page }) => {
        const { id } = await openEditor(page);
        const reasoning = await page.evaluate(async id => {
            const { chat, syncMesToSwipe, syncSwipeToMes, updateMessageTokenCount } = await import('./script.js');
            const { getTokenCountAsync } = await import('./scripts/tokenizers.js');
            const mes = chat[id];
            mes.extra.token_count = await getTokenCountAsync('Changed reasoning' + mes.mes, 0);
            syncMesToSwipe(id);
            mes.extra.reasoning = 'Changed reasoning';
            await updateMessageTokenCount(mes);
            syncSwipeToMes(id, 0);
            return mes.extra.reasoning;
        }, id);
        expect(reasoning).toBe('Changed reasoning');
    });

    test('ignores a count if the edited swipe is replaced at the same index', async ({ page }) => {
        const { id } = await openEditor(page);
        const result = await page.evaluate(async id => {
            const { chat, syncSwipeToMes, updateMessageTokenCount } = await import('./script.js');
            const mes = chat[id];
            const count = updateMessageTokenCount(mes);
            mes.swipe_info[0] = { extra: { ...mes.extra, token_count: 123 } };
            syncSwipeToMes(id, 0);
            await count;
            return [mes.extra.token_count, mes.swipe_info[0].extra.token_count];
        }, id);
        expect(result).toEqual([123, 123]);
    });

    test('recounts an earlier message while a swipe is generated', async ({ page }) => {
        const { id, message } = await openEditor(page);
        let finishReply = () => { };
        const replyFinished = new Promise(resolve => { finishReply = resolve; });
        await page.route('**/api/backends/chat-completions/generate', async route => {
            await replyFinished;
            await route.fulfill({ json: { choices: [{ index: 0, message: { content: 'New swipe' } }] } });
        });
        const request = page.waitForRequest('**/api/backends/chat-completions/generate');
        await message.locator('.mes_edit_cancel').click();
        await page.evaluate(async () => {
            const { addOneMessage, changeMainAPI, chat, setOnlineStatus } = await import('./script.js');
            const { oai_settings } = await import('./scripts/openai.js');
            changeMainAPI('openai');
            Object.assign(oai_settings, { chat_completion_source: 'custom', custom_model: 'test', custom_url: 'http://127.0.0.1:1', stream_openai: false });
            setOnlineStatus('Valid');
            for (const [mes, is_user] of [['Hello', true], ['Reply', false]]) {
                chat.push({ name: is_user ? 'User' : 'Assistant', is_user, is_system: false, mes, extra: {}, swipe_id: 0, swipes: [mes], swipe_info: [{ extra: {} }] });
                addOneMessage(chat[chat.length - 1]);
            }
        });
        await page.locator('#chat .last_mes .swipe_right').click();
        await request;
        await page.evaluate(async id => {
            const { chat, updateMessageTokenCount } = await import('./script.js');
            chat[id].mes = 'Edited during the swipe';
            await updateMessageTokenCount(chat[id]);
        }, id);
        const { stored, expected } = await getCounts(page, id);
        expect(stored).toBe(expected);
        finishReply();
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('New swipe');
    });

    for (const [name, options] of [['when the setting is off', { enabled: false }], ['to a system message', { isSystem: true }]]) {
        test(`does not add a count ${name}`, async ({ page }) => {
            const { id, message } = await openEditor(page, { ...options, tokenCount: 0 });
            await message.locator('.edit_textarea').fill('Edited');
            await message.locator('.mes_edit_done').click();
            await expect(message.locator('.mes_text')).toHaveText('Edited');
            await page.evaluate(async id => {
                const { chat, updateMessageTokenCount } = await import('./script.js');
                await updateMessageTokenCount(chat[id]);
            }, id);
            expect((await getCounts(page, id)).stored).toBeUndefined();
        });
    }
});
