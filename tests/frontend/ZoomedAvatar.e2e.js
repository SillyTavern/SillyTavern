import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.use({ hasTouch: true });

for (const [name, width, height, imageWidth, imageHeight] of [
    ['narrow avatar on a landscape phone', 844, 390, 300, 1800],
    ['portrait avatar on a tablet', 820, 1180, 800, 1200],
    ['small avatar on a phone', 390, 844, 128, 128],
]) {
    test(`Zoomed ${name} fits between the bars and can be closed by touch`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.route('**/api/settings/get', async route => {
            const response = await route.fetch();
            const data = await response.json();
            data.settings = JSON.stringify({ ...JSON.parse(data.settings), firstRun: false, main_api: 'kobold' });
            await route.fulfill({ response, json: data });
        });
        await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
        await page.route('**/img/zoom-test.svg', route => route.fulfill({
            contentType: 'image/svg+xml',
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}"><rect width="100%" height="100%"/></svg>`,
        }));
        await testSetup.awaitST({ page });
        await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
        await page.evaluate(async () => {
            const { addOneMessage, chat, newAssistantChat } = await import('/script.js');
            await newAssistantChat({ temporary: true });
            const message = { name: 'Assistant', is_user: false, is_system: false, mes: 'Hello', force_avatar: '/img/zoom-test.svg', extra: {} };
            chat.push(message);
            addOneMessage(message);
        });

        await page.locator('#chat .mes .avatar').last().tap();
        const zoom = page.locator('body > .zoomed_avatar');
        await zoom.locator('img').evaluate(img => img.decode());
        const panel = await zoom.boundingBox();
        const topBar = await page.locator('#top-bar').boundingBox();
        const form = page.locator('#send_form');
        const initialForm = await form.boundingBox();
        expect(panel.y).toBeGreaterThanOrEqual(topBar.y + topBar.height);
        expect(panel.y + panel.height).toBeLessThanOrEqual(initialForm.y);
        expect.soft(panel.width).toBeCloseTo(panel.height * imageWidth / imageHeight, 0);

        const draft = 'One\nTwo\nThree\nFour\nFive\nSix';
        await page.locator('#send_textarea').fill(draft);
        await expect.poll(async () => (await form.boundingBox()).height).toBeGreaterThan(initialForm.height);
        await expect.poll(async () => {
            const resized = await zoom.boundingBox();
            const input = await form.boundingBox();
            return input.y - (resized.y + resized.height);
        }).toBeGreaterThanOrEqual(0);
        await expect(zoom.locator('.panelControlBar')).toHaveCSS('opacity', '1');
        const preview = await zoom.boundingBox();
        await zoom.locator('img').tap();
        const viewer = page.locator('dialog.avatar-viewer[open]:not([opening])');
        const picture = viewer.locator('.popup-content img');
        await expect(picture).toBeVisible();
        await expect(zoom).toBeHidden();
        const expanded = await picture.boundingBox();
        expect(expanded.height).toBeGreaterThan(preview.height);
        expect(expanded.y + expanded.height / 2).toBeCloseTo(height / 2, 0);
        await expect(picture).toBeInViewport({ ratio: 0.99 });
        await picture.tap();
        await expect.poll(async () => (await picture.boundingBox()).width).toBeCloseTo(2 * expanded.width, 0);
        await viewer.locator('.popup-button-close').tap();
        await expect(viewer).toHaveCount(0);
        await expect(page.locator('#send_textarea')).toHaveValue(draft);
        await expect(zoom).toBeVisible();
        await zoom.locator('.dragClose').tap();
        await expect(zoom).toHaveCount(0);
    });
}
