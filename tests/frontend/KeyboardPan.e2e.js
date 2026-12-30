import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test('keep the focused input and send button visible when the keyboard pans to the caret', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const input = page.locator('#send_textarea');
    await input.fill('Unsent draft');
    await page.locator('#send_but').evaluate(button => button.classList.remove('displayNone'));
    // Count real activations without letting the app send the draft.
    const send = page.locator('#send_but');
    await send.evaluate(button => {
        button.dataset.clicks = '0';
        button.addEventListener('click', event => {
            event.stopImmediatePropagation();
            button.dataset.clicks = String(Number(button.dataset.clicks) + 1);
        }, true);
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
            const rect = await send.boundingBox();
            const x = rect.x + rect.width / 2;
            const y = rect.y + rect.height / 2;
            await page.mouse.click(x, y);
            await expect(send).toHaveAttribute('data-clicks', '1');
            await expect(input).toBeFocused();
            await page.touchscreen.tap(x, y);
            await expect(send).toHaveAttribute('data-clicks', '2');
            await expect(input).toBeFocused();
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
