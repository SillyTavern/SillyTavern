import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Long chat rendering and keyboard observer performance', () => {
    test.beforeEach(testSetup.awaitST);

    test('applies content-visibility to off-screen messages while preserving native full-text find and last_mes', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { newAssistantChat, printMessages, addOneMessage } = await import('/script.js');
            const { power_user } = await import('/scripts/power-user.js');
            const ctx = window.SillyTavern.getContext();

            power_user.chat_truncation = 0;
            await newAssistantChat({ temporary: true });
            ctx.chat.length = 0;

            const total = 120;
            for (let i = 0; i < total; i++) {
                const needle = i === 0
                    ? 'UNIQUE_HEAD_FIND_TOKEN'
                    : i === 60
                        ? 'UNIQUE_MIDDLE_FIND_TOKEN'
                        : i === total - 1
                            ? 'UNIQUE_TAIL_FIND_TOKEN'
                            : `msg_${i}`;
                ctx.chat.push({
                    name: i % 2 === 0 ? 'User' : 'Assistant',
                    is_user: i % 2 === 0,
                    is_system: false,
                    send_date: new Date().toISOString(),
                    mes: `Message ${i} paragraph with searchable marker ${needle}.`,
                    extra: {},
                });
            }

            await printMessages();
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

            const firstMes = document.querySelector('#chat > .mes[mesid="0"]');
            const lastMes = document.querySelector(`#chat > .mes[mesid="${total - 1}"]`);
            const firstCv = firstMes ? getComputedStyle(firstMes).contentVisibility : null;
            const lastCv = lastMes ? getComputedStyle(lastMes).contentVisibility : null;

            // Append one message and ensure only the newest message holds .last_mes
            const appended = {
                name: 'Assistant',
                is_user: false,
                is_system: false,
                send_date: new Date().toISOString(),
                mes: 'Appended message with UNIQUE_APPEND_FIND_TOKEN.',
                extra: {},
            };
            ctx.chat.push(appended);
            addOneMessage(appended);
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

            const lastMesNodes = document.querySelectorAll('#chat > .mes.last_mes');
            const chatEl = document.getElementById('chat');
            chatEl.scrollTop = chatEl.scrollHeight;
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

            const findInPage = (needle) => {
                window.getSelection()?.removeAllRanges();
                const found = window.find(needle, false, false, true, false, false, false);
                const anchor = window.getSelection()?.anchorNode?.parentElement;
                const mes = anchor?.closest('.mes');
                return {
                    found,
                    mesid: mes?.getAttribute('mesid') ?? null,
                    height: mes ? Math.round(mes.getBoundingClientRect().height) : 0,
                };
            };

            return {
                mountedCount: document.querySelectorAll('#chat > .mes').length,
                lastMesCount: lastMesNodes.length,
                lastMesId: lastMesNodes[0]?.getAttribute('mesid') ?? null,
                firstCv,
                lastCv,
                findHead: findInPage('UNIQUE_HEAD_FIND_TOKEN'),
                findMid: findInPage('UNIQUE_MIDDLE_FIND_TOKEN'),
                findAppend: findInPage('UNIQUE_APPEND_FIND_TOKEN'),
            };
        });

        expect(result.mountedCount).toBe(121);
        expect(result.lastMesCount).toBe(1);
        expect(result.lastMesId).toBe('120');
        expect(result.firstCv).toBe('auto');
        expect(result.lastCv).toBe('visible');

        expect(result.findHead.found).toBe(true);
        expect(result.findHead.mesid).toBe('0');
        expect(result.findHead.height).toBeGreaterThan(0);

        expect(result.findMid.found).toBe(true);
        expect(result.findMid.mesid).toBe('60');
        expect(result.findMid.height).toBeGreaterThan(0);

        expect(result.findAppend.found).toBe(true);
        expect(result.findAppend.mesid).toBe('120');
        expect(result.findAppend.height).toBeGreaterThan(0);
    });

    test('preserves keyboard interactable propagation for extensions, disabled ancestors, and registered selectors', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { registerInteractableType } = await import('/scripts/keyboard.js');
            const flush = () => new Promise(r => setTimeout(r, 20));

            const host = document.createElement('div');
            host.className = 'test-kb-host';
            const menuBtn = document.createElement('div');
            menuBtn.className = 'menu_button';
            host.appendChild(menuBtn);
            document.body.appendChild(host);
            await flush();

            const initialTabIndex = menuBtn.getAttribute('tabindex');
            const initialInteractable = menuBtn.classList.contains('interactable');

            // Toggling disabled on an ancestor must still remove and restore descendant tabindex
            host.classList.add('disabled');
            await flush();
            const disabledTabIndex = menuBtn.getAttribute('tabindex');

            host.classList.remove('disabled');
            await flush();
            const restoredTabIndex = menuBtn.getAttribute('tabindex');

            // Registering a descendant selector and toggling its ancestor class must initialize descendants
            registerInteractableType('.test-dyn-parent .test-dyn-child');
            const dynParent = document.createElement('div');
            const dynChild = document.createElement('div');
            dynChild.className = 'test-dyn-child';
            dynParent.appendChild(dynChild);
            document.body.appendChild(dynParent);
            await flush();

            const beforeParentClass = dynChild.classList.contains('interactable');
            dynParent.classList.add('test-dyn-parent');
            await flush();
            const afterParentClass = dynChild.classList.contains('interactable');
            const afterParentTabIndex = dynChild.getAttribute('tabindex');

            host.remove();
            dynParent.remove();

            return {
                initialTabIndex,
                initialInteractable,
                disabledTabIndex,
                restoredTabIndex,
                beforeParentClass,
                afterParentClass,
                afterParentTabIndex,
            };
        });

        expect(result.initialInteractable).toBe(true);
        expect(result.initialTabIndex).toBe('0');
        expect(result.disabledTabIndex).toBeNull();
        expect(result.restoredTabIndex).toBe('0');
        expect(result.beforeParentClass).toBe(false);
        expect(result.afterParentClass).toBe(true);
        expect(result.afterParentTabIndex).toBe('0');
    });

    test('prevents off-screen flex-shrink collapse and scroll height jumping on mobile viewports', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });

        const result = await page.evaluate(async () => {
            const { newAssistantChat, printMessages } = await import('/script.js');
            const { power_user } = await import('/scripts/power-user.js');
            const ctx = window.SillyTavern.getContext();

            power_user.chat_truncation = 0;
            await newAssistantChat({ temporary: true });
            ctx.chat.length = 0;

            const longPara = 'The rain drums steadily against the stained-glass windows as she sets the brass lantern onto the mahogany archive desk, illuminating rows of leather-bound ledgers without truncation.';
            const total = 160;
            for (let i = 0; i < total; i++) {
                const isUser = i % 2 === 0;
                ctx.chat.push({
                    name: isUser ? 'User' : 'Assistant',
                    is_user: isUser,
                    is_system: false,
                    send_date: new Date().toISOString(),
                    mes: isUser
                        ? `Turn ${i}: Short reply.`
                        : `${longPara}\n\n${longPara}\n\n${longPara}`,
                    extra: {},
                });
            }

            await printMessages();
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

            const chatEl = document.getElementById('chat');
            const firstMes = document.querySelector('#chat > .mes[mesid="0"]');
            const secondMes = document.querySelector('#chat > .mes[mesid="1"]');
            const initialScrollHeight = chatEl.scrollHeight;
            const firstFlexShrink = firstMes ? getComputedStyle(firstMes).flexShrink : null;
            const firstRectH = firstMes ? Math.round(firstMes.getBoundingClientRect().height) : 0;
            const secondRectH = secondMes ? Math.round(secondMes.getBoundingClientRect().height) : 0;

            // Scroll up from bottom in increments, then oscillate down and back up over visited messages.
            chatEl.scrollTop = chatEl.scrollHeight;
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

            let maxSingleStepChurn = 0;
            for (let step = 0; step < 12; step++) {
                const shBefore = chatEl.scrollHeight;
                chatEl.scrollTop = Math.max(0, chatEl.scrollTop - 320);
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                maxSingleStepChurn = Math.max(maxSingleStepChurn, Math.abs(chatEl.scrollHeight - shBefore));
            }

            // Re-scrolling back down and up over already-visited messages must not re-collapse their heights.
            let visitedChurn = 0;
            for (const delta of [320, 320, 320, 320, -320, -320, -320, -320]) {
                const shBefore = chatEl.scrollHeight;
                chatEl.scrollTop = Math.max(0, chatEl.scrollTop + delta);
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                visitedChurn += Math.abs(chatEl.scrollHeight - shBefore);
            }

            return {
                initialScrollHeight,
                firstFlexShrink,
                firstRectH,
                secondRectH,
                maxSingleStepChurn,
                visitedChurn,
            };
        });

        // Without flex-shrink: 0, off-screen messages collapse to ~10px padding and total scrollHeight collapses to ~2000px.
        expect(result.firstFlexShrink).toBe('0');
        expect(result.firstRectH).toBeGreaterThanOrEqual(70);
        expect(result.secondRectH).toBeGreaterThan(result.firstRectH);
        expect(result.initialScrollHeight).toBeGreaterThan(25000);
        expect(result.maxSingleStepChurn).toBeLessThan(600);
        expect(result.visitedChurn).toBeLessThan(200);
    });
});
