import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test('keep the focused input and send button visible when the keyboard pans to the caret', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const input = page.locator('#send_textarea');
    await input.fill('Unsent draft');
    // Count real activations without sending the draft or starting generation.
    const actions = page.locator('#send_but, #mes_continue, #mes_impersonate');
    await expect(actions).toHaveCount(3);
    await actions.evaluateAll(buttons => {
        for (const button of buttons) {
            button.classList.remove('displayNone');
            button.style.display = 'flex';
            button.dataset.clicks = '0';
            button.addEventListener('click', event => {
                event.stopImmediatePropagation();
                button.dataset.clicks = String(Number(button.dataset.clicks) + 1);
            }, true);
        }
    });
    const measure = (loss, offset, scale = 1) => page.evaluate(async ({ loss, offset, scale }) => {
        const vp = window.visualViewport;
        Object.defineProperties(vp, {
            height: { configurable: true, value: innerHeight - loss },
            offsetTop: { configurable: true, value: offset },
            scale: { configurable: true, value: scale },
        });
        vp.dispatchEvent(new Event('resize'));
        vp.dispatchEvent(new Event('scroll'));
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const button = document.getElementById('send_but');
        const rect = button.getBoundingClientRect();
        const field = document.getElementById('send_textarea').getBoundingClientRect();
        return {
            bottom: Math.max(rect.bottom, field.bottom), visible: vp.offsetTop + vp.height,
            hit: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
        };
    }, { loss, offset, scale });

    for (const [width, height, keyboard] of [[320, 568, 240], [390, 844, 320], [844, 390, 160]]) {
        await page.setViewportSize({ width, height });
        await input.focus();
        const base = await measure(0, 0);
        const overlay = await measure(keyboard, keyboard - 64);
        expect.soft(overlay.hit).toBe(true);
        expect.soft(overlay.bottom).toBeLessThanOrEqual(overlay.visible + 1);
        if (width === 390) {
            for (const action of await actions.all()) {
                const rect = await action.boundingBox();
                const x = rect.x + rect.width / 2;
                const y = rect.y + rect.height / 2;
                await page.mouse.click(x, y);
                await expect(action).toHaveAttribute('data-clicks', '1');
                await expect(input).toBeFocused();
                await page.touchscreen.tap(x, y);
                await expect(action).toHaveAttribute('data-clicks', '2');
                await expect(input).toBeFocused();
            }
            // Open the list before the visual viewport moves, without another input event.
            await measure(0, 0);
            await input.fill('/se');
            const list = page.locator('body > .autoComplete-wrap:not(.isFloating) .autoComplete');
            await expect(list).toBeVisible();
            const anchorGap = () => list.evaluate(element => {
                const field = document.getElementById('send_textarea');
                return Math.abs(element.getBoundingClientRect().bottom - field.getBoundingClientRect().top);
            });
            await measure(keyboard, keyboard - 64);
            expect(await anchorGap()).toBeLessThan(1);
            await measure(0, 0);
            expect(await anchorGap()).toBeLessThan(1);
            await input.press('Escape');
            await expect(list).toBeHidden();
            await input.fill('Unsent draft');
            await measure(keyboard, keyboard - 64);

            // Mount a docked reply after focus without registering or sending a real reply.
            const mounted = await page.evaluateHandle(async () => {
                const { QuickReply } = await import('/scripts/extensions/quick-reply/src/QuickReply.js');
                const reply = new QuickReply();
                reply.label = 'Test reply';
                reply.message = 'Test reply';
                const button = reply.render();
                button.dataset.clicks = '0';
                reply.onExecute = () => { button.dataset.clicks = String(Number(button.dataset.clicks) + 1); };
                const group = document.createElement('div');
                group.className = 'qr--buttons';
                group.append(button);
                const bar = document.getElementById('qr--bar') ?? document.createElement('div');
                bar.prepend(group);
                if (bar.isConnected) return group;
                bar.id = 'qr--bar';
                document.getElementById('send_form').prepend(bar);
                return bar;
            });
            const reply = page.locator('#qr--bar .qr--button[data-clicks]');
            await expect(reply).toHaveAttribute('tabindex', '0');
            await reply.locator('.qr--button-label').tap();
            await expect(reply).toHaveAttribute('data-clicks', '1');
            await expect(input).toBeFocused();
            await mounted.evaluate(element => element.remove());
            await page.locator('#options_button').tap();
            await expect(page.locator('#options')).toBeVisible();
            await page.locator('#options_button').tap();
            await expect(page.locator('#options')).toBeHidden();
            await input.focus();
            await measure(keyboard, keyboard - 64);

            // An inert message action at the scroll limit must take focus without moving before release.
            await page.evaluate(() => {
                const chat = document.getElementById('chat');
                const message = document.createElement('div');
                message.style.cssText = 'flex: 0 0 100vh; display: flex; align-items: end';
                const action = document.createElement('button');
                action.type = 'button';
                action.textContent = 'Test message action';
                action.dataset.clicks = '0';
                action.addEventListener('click', () => {
                    action.dataset.clicks = String(Number(action.dataset.clicks) + 1);
                });
                message.append(action);
                chat.append(message);
                chat.scrollTop = chat.scrollHeight;
            });
            const action = page.getByRole('button', { name: 'Test message action' });
            await action.click();
            await expect(action).toHaveAttribute('data-clicks', '1');
            await expect(action).toBeFocused();
            await expect(page.locator('#sheld')).not.toHaveClass(/keyboard-overlay/);
            await action.evaluate(button => button.parentElement.remove());
            await input.focus();
        }
        expect.soft((await measure(keyboard, 0, 1.4)).bottom).toBeCloseTo(base.bottom, 0);
        await measure(keyboard, 0);
        await input.blur();
        expect.soft((await measure(keyboard, 0)).bottom).toBeCloseTo(base.bottom, 0);
        await page.setViewportSize({ width, height: height - keyboard });
        await input.focus();
        expect.soft(Math.abs((await measure(0, 0)).bottom - (height - keyboard))).toBeLessThan(6);
        await expect(input).toHaveValue('Unsent draft');
    }
});
