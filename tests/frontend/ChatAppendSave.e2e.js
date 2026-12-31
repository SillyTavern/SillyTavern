import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/**
 * Helper to select the default character (Seraphina) and start a clean persisted chat.
 * @param {import('@playwright/test').Page} page
 */
async function openPersistedCharacterChat(page) {
    await page.evaluate(async () => {
        const delay = ms => new Promise(r => setTimeout(r, ms));
        const waitFor = async (fn, timeoutMs = 10000) => {
            const start = Date.now();
            while (Date.now() - start < timeoutMs) {
                if (fn()) return;
                await delay(50);
            }
            throw new Error('Timed out waiting for persisted character chat');
        };

        for (let i = 0; i < 10; i++) {
            const ok = document.querySelector('.popup:popover-open .popup-button-ok, dialog[open] .popup-button-ok');
            if (!ok) break;
            ok.click();
            await delay(200);
        }

        const { selectCharacterById, doNewChat } = await import('/script.js');
        const getCtx = () => window.SillyTavern.getContext();
        await waitFor(() => Array.isArray(getCtx().characters) && getCtx().characters.length > 0);
        await selectCharacterById(0);
        await waitFor(() => getCtx().characterId !== undefined && Boolean(getCtx().characters[getCtx().characterId]?.chat));
        await doNewChat({ deleteCurrentChat: false });
        await waitFor(() => {
            const c = getCtx();
            return c.characterId !== undefined && Boolean(c.characters[c.characterId]?.chat) && c.chat.length > 0;
        });
    });
}

test.describe('Append-only chat save fast path (/api/chats/append)', () => {
    test.beforeEach(testSetup.awaitST);

    test('uses /api/chats/append for sequential new messages and immediately after getChat() reload', async ({ page }) => {
        await openPersistedCharacterChat(page);

        /** @type {{ url: string, status: number, bodySize: number }[]} */
        const calls = [];
        page.on('response', (res) => {
            const url = new URL(res.url()).pathname;
            if (url === '/api/chats/save' || url === '/api/chats/append') {
                const postData = res.request().postDataBuffer();
                calls.push({ url, status: res.status(), bodySize: postData ? postData.length : 0 });
            }
        });

        // Initial baseline save with realistic user and assistant messages
        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chatMetadata.tainted = true;
            for (let i = 0; i < 5; i++) {
                const isUser = i % 2 === 0;
                const text = `Seed message ${i}: ` + 'a'.repeat(400);
                const sendDate = new Date().toISOString();
                ctx.chat.push(isUser
                    ? { name: 'User', is_user: true, is_system: false, send_date: sendDate, mes: text, extra: {} }
                    : { name: 'Seraphina', is_user: false, is_system: false, send_date: sendDate, mes: text, swipe_id: 0, swipes: [text], swipe_info: [{ send_date: sendDate, extra: {} }], extra: {} });
            }
            await saveChat();
        });

        const fullSaveCall = calls.at(-1);
        expect(fullSaveCall?.url).toBe('/api/chats/save');
        expect(fullSaveCall?.status).toBe(200);
        calls.length = 0;

        // Two consecutive tail appends must both hit /api/chats/append with tiny payloads
        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            const d1 = new Date().toISOString();
            const d2 = new Date().toISOString();
            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: d1, mes: 'Append turn 1', extra: {} });
            await saveChat();
            ctx.chat.push({ name: 'Seraphina', is_user: false, is_system: false, send_date: d2, mes: 'Append turn 2', swipe_id: 0, swipes: ['Append turn 2'], swipe_info: [{ send_date: d2, extra: {} }], extra: {} });
            await saveChat();
        });

        expect(calls.map(c => c.url)).toEqual(['/api/chats/append', '/api/chats/append']);
        expect(calls.every(c => c.status === 200)).toBe(true);
        expect(calls[0].bodySize).toBeLessThan(fullSaveCall.bodySize);

        // Reload from disk via getChat() and verify the VERY FIRST append hits /api/chats/append
        calls.length = 0;
        const reloaded = await page.evaluate(async () => {
            const { getChat, saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            await getChat();
            const textsAfterReload = ctx.chat.slice(-2).map(m => m.mes);

            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Append right after getChat', extra: {} });
            await saveChat();

            await getChat();
            const lastText = ctx.chat.at(-1)?.mes;
            return { textsAfterReload, lastText, totalCount: ctx.chat.length };
        });

        expect(reloaded.textsAfterReload).toEqual(['Append turn 1', 'Append turn 2']);
        expect(reloaded.lastText).toBe('Append right after getChat');
        expect(calls.map(c => c.url)).toEqual(['/api/chats/append']);
    });

    test('falls back to /api/chats/save on historical edit, deep extension extra mutation, metadata edit, delete, and branch save', async ({ page }) => {
        await openPersistedCharacterChat(page);

        /** @type {string[]} */
        const endpoints = [];
        page.on('response', (res) => {
            const url = new URL(res.url()).pathname;
            if (url === '/api/chats/save' || url === '/api/chats/append') {
                endpoints.push(url);
            }
        });

        // Establish synced baseline
        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chatMetadata.tainted = true;
            ctx.chat.push({
                name: 'User',
                is_user: true,
                is_system: false,
                send_date: new Date().toISOString(),
                mes: 'Original message 1',
                extra: { tracker: { hp: 100 } },
            });
            await saveChat();
        });
        endpoints.length = 0;

        // 1. Historical text edit + tail push => must fall back to full save
        const afterHistEdit = await page.evaluate(async () => {
            const { saveChat, getChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            const targetIdx = ctx.chat.length - 1;
            ctx.chat[targetIdx].mes = 'Edited historical message 1';
            ctx.chat.push({ name: 'Seraphina', is_user: false, is_system: false, send_date: new Date().toISOString(), mes: 'Reply 2', extra: {} });
            await saveChat();
            await getChat();
            return { edited: ctx.chat[targetIdx]?.mes, tail: ctx.chat.at(-1)?.mes };
        });
        expect(endpoints).toEqual(['/api/chats/save']);
        expect(afterHistEdit).toEqual({ edited: 'Edited historical message 1', tail: 'Reply 2' });
        endpoints.length = 0;

        // 2. Deep nested extension mutation in extra + tail push => must fall back to full save
        const afterDeepMutation = await page.evaluate(async () => {
            const { saveChat, getChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            const trackerMsg = ctx.chat.find(m => m.extra?.tracker);
            trackerMsg.extra.tracker.hp = 42;
            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Reply 3', extra: {} });
            await saveChat();
            await getChat();
            const reloadedMsg = ctx.chat.find(m => m.extra?.tracker);
            return { hp: reloadedMsg?.extra?.tracker?.hp, tail: ctx.chat.at(-1)?.mes };
        });
        expect(endpoints).toEqual(['/api/chats/save']);
        expect(afterDeepMutation).toEqual({ hp: 42, tail: 'Reply 3' });
        endpoints.length = 0;

        // 3. chat_metadata mutation + tail push => must fall back to full save
        const afterMetaEdit = await page.evaluate(async () => {
            const { saveChat, getChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chatMetadata.note_prompt = 'Updated author note';
            ctx.chat.push({ name: 'Seraphina', is_user: false, is_system: false, send_date: new Date().toISOString(), mes: 'Reply 4', extra: {} });
            await saveChat();
            await getChat();
            return { note: ctx.chatMetadata.note_prompt, tail: ctx.chat.at(-1)?.mes };
        });
        expect(endpoints).toEqual(['/api/chats/save']);
        expect(afterMetaEdit).toEqual({ note: 'Updated author note', tail: 'Reply 4' });
        endpoints.length = 0;

        // 4. Delete message => full save, then next append resumes fast path
        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chat.pop();
            await saveChat();
            ctx.chat.push({ name: 'Seraphina', is_user: false, is_system: false, send_date: new Date().toISOString(), mes: 'Reply 4b', extra: {} });
            await saveChat();
        });
        expect(endpoints).toEqual(['/api/chats/save', '/api/chats/append']);
        endpoints.length = 0;

        // 5. Saving a separate branch via chatName must use /save without breaking active chat's append state
        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            await saveChat({ chatName: `branch-copy-${Date.now()}` });
            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'After branch copy', extra: {} });
            await saveChat();
        });
        expect(endpoints).toEqual(['/api/chats/save', '/api/chats/append']);
    });

    test('transparently falls back to /api/chats/save on 409 stale conflict and preserves integrity popup on 400 integrity', async ({ page }) => {
        await openPersistedCharacterChat(page);

        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chatMetadata.tainted = true;
            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Initial msg', extra: {} });
            await saveChat();
        });

        // Simulate a 409 stale response once on /api/chats/append
        let injected409 = false;
        await page.route('**/api/chats/append', async (route) => {
            if (!injected409) {
                injected409 = true;
                await route.fulfill({
                    status: 409,
                    contentType: 'application/json',
                    body: JSON.stringify({ error: 'stale' }),
                });
                return;
            }
            await route.continue();
        });

        /** @type {{ url: string, status: number }[]} */
        const log = [];
        page.on('response', (res) => {
            const url = new URL(res.url()).pathname;
            if (url === '/api/chats/save' || url === '/api/chats/append') {
                log.push({ url, status: res.status() });
            }
        });

        const healed = await page.evaluate(async () => {
            const { saveChat, getChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            const d = new Date().toISOString();
            ctx.chat.push({ name: 'Seraphina', is_user: false, is_system: false, send_date: d, mes: 'Healed after 409', swipe_id: 0, swipes: ['Healed after 409'], swipe_info: [{ send_date: d, extra: {} }], extra: {} });
            await saveChat();
            await getChat();
            return ctx.chat.at(-1)?.mes;
        });

        expect(healed).toBe('Healed after 409');
        expect(log).toEqual([
            { url: '/api/chats/append', status: 409 },
            { url: '/api/chats/save', status: 200 },
        ]);

        // Now simulate a 400 integrity mismatch on /api/chats/append and ensure the confirmation popup appears (no silent overwrite)
        await page.unroute('**/api/chats/append');
        await page.route('**/api/chats/append', async (route) => {
            await route.fulfill({
                status: 400,
                contentType: 'application/json',
                body: JSON.stringify({ error: 'integrity' }),
            });
        });

        // Trigger save without awaiting popup resolution, verify integrity dialog appears
        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Integrity check trigger', extra: {} });
            saveChat();
        });

        await expect(page.locator('.popup:popover-open, dialog[open]').filter({ hasText: /integrity check failed/i })).toBeVisible({ timeout: 5000 });
        await page.unroute('**/api/chats/append');
    });

    test('real sendMessageAsUser() uses /api/chats/append after initial tainted sync and falls back cleanly on 404', async ({ page }) => {
        await openPersistedCharacterChat(page);

        /** @type {{ url: string, status: number }[]} */
        const calls = [];
        page.on('response', (res) => {
            const url = new URL(res.url()).pathname;
            if (url === '/api/chats/save' || url === '/api/chats/append') {
                calls.push({ url, status: res.status() });
            }
        });

        // First sendMessageAsUser sets chat_metadata.tainted = true -> full save; second uses /append
        await page.evaluate(async () => {
            const { sendMessageAsUser } = await import('/script.js');
            await sendMessageAsUser('Real user turn 1');
            await sendMessageAsUser('Real user turn 2');
        });

        expect(calls.map(c => c.url)).toEqual(['/api/chats/save', '/api/chats/append']);
        expect(calls.every(c => c.status === 200)).toBe(true);

        // Simulate older server returning 404 on /api/chats/append -> must fall back to /api/chats/save seamlessly
        calls.length = 0;
        await page.route('**/api/chats/append', async (route) => {
            await route.fulfill({ status: 404, body: 'Not Found' });
        });

        const persisted = await page.evaluate(async () => {
            const { sendMessageAsUser, getChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            await sendMessageAsUser('Real user turn 3 after 404');
            await getChat();
            return ctx.chat.at(-1)?.mes;
        });

        await page.unroute('**/api/chats/append');
        expect(persisted).toBe('Real user turn 3 after 404');
        expect(calls).toEqual([
            { url: '/api/chats/append', status: 404 },
            { url: '/api/chats/save', status: 200 },
        ]);
    });

    test('detects in-memory swipe migration during getChat() and falls back to /api/chats/save once', async ({ page }) => {
        await openPersistedCharacterChat(page);

        /** @type {string[]} */
        const urls = [];
        page.on('response', (res) => {
            const url = new URL(res.url()).pathname;
            if (url === '/api/chats/save' || url === '/api/chats/append') {
                urls.push(url);
            }
        });

        // Persist a legacy assistant message without swipes directly via saveChat()
        await page.evaluate(async () => {
            const { saveChat, getChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chatMetadata.tainted = true;
            ctx.chat.push({ name: 'Seraphina', is_user: false, is_system: false, send_date: new Date().toISOString(), mes: 'Legacy assistant line without swipes', extra: {} });
            await saveChat();
            // Reload triggers printMessages() -> updateSwipeCounter() -> ensureSwipes() in-place migration
            await getChat();
        });
        urls.length = 0;

        // First save must detect the migrated message and fall back to /save; second resumes /append
        await page.evaluate(async () => {
            const { saveChat } = await import('/script.js');
            const ctx = window.SillyTavern.getContext();
            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Turn after migration', extra: {} });
            await saveChat();
            ctx.chat.push({ name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Second turn resumes append', extra: {} });
            await saveChat();
        });

        expect(urls).toEqual(['/api/chats/save', '/api/chats/append']);
    });
});
