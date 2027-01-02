import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.use({ browserName: 'chromium', hasTouch: true, viewport: { width: 412, height: 850 } });

test.beforeEach(async ({ page }) => {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        settings.extension_settings.memory = { source: 'main', promptWords: 500, overrideResponseLength: 0 };
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    await testSetup.awaitST({ page });
    await page.locator('#extensions-settings-button .drawer-icon').click();
    await page.locator('#memory_settings .inline-drawer-header').click();
    await page.locator('#summarySettingsBlockToggle').click();
    await page.evaluate(async () => {
        await window.jQuery('#summarySettingsBlock, #memory_settings .inline-drawer-content').promise();
    });
});

for (const [key, sliderId, buttonId] of [
    ['promptInterval', 'memory_prompt_interval', 'memory_prompt_interval_auto'],
    ['promptForceWords', 'memory_prompt_words_force', 'memory_prompt_words_auto'],
]) {
    test(`auto-adjust saves ${key}`, async ({ page }) => {
        await page.evaluate(() => {
            const { chat } = window.SillyTavern.getContext();
            chat.splice(0, chat.length, ...Array.from({ length: 5 }, () => ({ mes: 'hello '.repeat(100), is_user: true })));
        });
        const slider = page.locator(`#${sliderId}`);
        const saved = matches => page.waitForRequest(request =>
            request.url().endsWith('/api/settings/save') && matches(request.postDataJSON().extension_settings.memory[key]), { timeout: 5000 });
        const maximum = Number(await slider.getAttribute('max'));
        await Promise.all([saved(value => value === maximum), slider.press('End')]);
        const [request] = await Promise.all([
            saved(value => value > 0 && value < maximum),
            page.locator(`#${buttonId}`).click(),
        ]);
        const value = request.postDataJSON().extension_settings.memory[key];
        await expect(slider).toHaveValue(String(value));
        await expect(page.locator(`#${sliderId}_value`)).toHaveText(String(value));
    });
}

test('scrolling over summary sliders preserves their settings', async ({ page }) => {
    const client = await page.context().newCDPSession(page);
    for (const [id, key, initial] of [
        ['memory_prompt_words', 'promptWords', 500],
        ['memory_override_response_length', 'overrideResponseLength', 0],
    ]) {
        const slider = page.locator('#' + id);
        await expect(slider).toBeVisible();
        await slider.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        const { x, y, width, height } = await slider.boundingBox();
        const start = { x: x + width * 0.75, y: y + height / 2 };
        const value = () => page.evaluate(k => window.SillyTavern.getContext().extensionSettings.memory[k], key);
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
        expect(Number(await slider.inputValue())).toBeGreaterThan(initial);
        expect.soft(await value()).toBe(initial);
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...start, y: start.y - 100 }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(async () => (await slider.boundingBox()).y).toBeLessThan(y - 10);
        expect.soft(await value()).toBe(initial);
        await expect.soft(slider).toHaveValue(String(initial));
        await expect.soft(page.locator('#' + id + '_value')).toHaveText(String(initial));
        await slider.tap({ position: { x: width * 0.6, y: height / 2 } });
        expect(await value()).toBeGreaterThan(initial);
        expect(await value()).toBe(Number(await slider.inputValue()));
    }
});
