import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const landscape = { width: 844, height: 390 };
test.use({ viewport: landscape });

test.beforeEach(async ({ page }) => {
    await testSetup.awaitST({ page });
    const appReady = allowOnboarding => {
        const context = window.SillyTavern?.getContext();
        return context?.eventSource.autoFireLastArgs.has(context.eventTypes.APP_READY)
            || (allowOnboarding && document.querySelector('dialog[open] .onboarding'));
    };
    await page.waitForFunction(appReady, true);
    const welcome = page.locator('dialog[open]:has(.onboarding) .popup-button-ok');
    if (await welcome.count()) {
        await welcome.click();
        await page.waitForFunction(appReady, false);
    }
});

for (const viewport of [{ width: 320, height: 640 }, landscape]) {
    test.describe(`Touch at ${viewport.width}x${viewport.height}`, () => {
        test.use({ hasTouch: true, viewport });

        test('drawer icons cover their slots and edge taps open and switch panels', async ({ page }) => {
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
            const drawers = page.locator('#top-settings-holder > .drawer');
            const coverage = await drawers.evaluateAll(slots => slots.map(slot => {
                const toggle = slot.querySelector(':scope > .drawer-toggle');
                const icon = toggle.querySelector(':scope > .drawer-icon');
                const rect = slot.getBoundingClientRect();
                const filled = [toggle, icon].every(element => {
                    const box = element.getBoundingClientRect();
                    return ['left', 'right', 'top', 'bottom'].every(edge => Math.abs(rect[edge] - box[edge]) < 1);
                });
                const hits = [rect.left + 1, rect.right - 1].every(x =>
                    [rect.top + 1, rect.bottom - 1].every(y => document.elementFromPoint(x, y) === icon));
                return { id: slot.id, filled, hits };
            }));
            expect(coverage).toHaveLength(9);
            for (const { id, filled, hits } of coverage) {
                expect(filled, id).toBe(true);
                expect(hits, id).toBe(true);
            }

            const edge = { position: { x: 2, y: 2 } };
            await page.locator('#sys-settings-button').tap(edge);
            await expect(page.locator('#rm_api_block')).toBeVisible();
            await page.locator('#advanced-formatting-button').tap(edge);
            await expect(page.locator('#AdvancedFormatting')).toBeVisible();
            await expect(page.locator('#rm_api_block')).toBeHidden();
        });
    });
}

test('fine pointers keep a compact, centered drawer target', async ({ page }) => {
    expect(await page.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(true);
    const drawer = page.locator('#sys-settings-button');
    const slot = await drawer.boundingBox();
    const toggle = await drawer.locator('.drawer-toggle').boundingBox();
    const icon = await drawer.locator('.drawer-icon').boundingBox();
    expect(toggle.width).toBeLessThan(slot.width);
    expect(icon.width).toBeCloseTo(toggle.width, 0);
    expect(icon.x + icon.width / 2).toBeCloseTo(slot.x + slot.width / 2, 0);
});
