import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

for (const width of [390, 1280]) {
    test.describe(`Extension settings at ${width}px`, () => {
        test.use({ viewport: { width, height: 800 }, hasTouch: width === 390 });

        test.beforeEach(async ({ page }) => {
            await testSetup.awaitST({ page });
            await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding')
                || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
            const welcome = page.locator('dialog[open]:has(.onboarding)');
            if (await welcome.count()) {
                await welcome.getByRole('textbox').fill('Test user');
                await welcome.locator('.popup-button-ok').click();
            }
            await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
            await page.locator('#extensions-settings-button > .drawer-toggle').click();
        });

        test('filters both columns by title while preserving drawer state and visibility', async ({ page }) => {
            const assets = page.locator('#assets_container .inline-drawer').first();
            const regex = page.locator('#regex_container .inline-drawer').first();
            const input = page.locator('#extension_search');
            await input.fill('regex');
            await expect(regex).toBeVisible();
            await expect(assets).toBeHidden();
            await input.fill('');
            await assets.locator(':scope > .inline-drawer-header > b').evaluate(label => label.textContent = 'Weather Fixture');
            await regex.locator(':scope > .inline-drawer-header > b').evaluate(label => label.textContent = 'Regex Fixture');
            await assets.locator(':scope > .inline-drawer-content').evaluate(content => {
                content.insertAdjacentHTML('beforeend', '<textarea>Private Fixture</textarea><div id="nested_fixture" class="inline-drawer"><div class="inline-drawer-header"><b>Nested</b></div></div>');
            });
            await page.locator('#extensions_settings2').evaluate(column => {
                column.insertAdjacentHTML('beforeend', '<div id="hidden_fixture" class="inline-drawer displayNone"><div class="inline-drawer-header"><b>Weather Fixture</b></div></div>');
            });
            await assets.locator(':scope > .inline-drawer-header .inline-drawer-icon').click();
            await expect(assets.locator(':scope > .inline-drawer-content')).toBeVisible();
            await expect(regex.locator(':scope > .inline-drawer-content')).toBeHidden();

            await input.fill('  WEATHER  ');
            await expect(assets).toBeVisible();
            await expect(regex).toBeHidden();
            await expect(page.locator('#nested_fixture')).toBeVisible();
            await expect(page.locator('#hidden_fixture')).toBeHidden();

            await input.fill('Private Fixture');
            await expect(assets).toBeHidden();
            await expect(regex).toBeHidden();
            await input.fill('regex');
            await expect(assets).toBeHidden();
            await expect(regex).toBeVisible();
            await expect(regex.locator(':scope > .inline-drawer-content')).toBeHidden();
            await regex.locator(':scope > .inline-drawer-header .inline-drawer-icon').press('Enter');
            await expect(regex.locator(':scope > .inline-drawer-content')).toBeVisible();

            await input.press('Escape');
            await expect(input).toHaveValue('');
            await expect(assets).toBeVisible();
            await expect(assets.locator(':scope > .inline-drawer-content')).toBeVisible();
            await expect(regex.locator(':scope > .inline-drawer-content')).toBeVisible();
            await expect(page.locator('#hidden_fixture')).toBeHidden();
        });

        test('restores the height of revealed textareas on the field-sizing fallback', async ({ page }) => {
            await page.evaluate(() => {
                const supports = CSS.supports.bind(CSS);
                CSS.supports = (...args) => args[0] === 'field-sizing' && args[1] === 'content'
                    ? false
                    : supports(...args);
            });
            // Emulate the unsupported CSS property while keeping real browser layout and scrollHeight.
            await page.addStyleTag({ content: 'textarea.autoSetHeight { field-sizing: fixed !important; }' });
            const toggle = page.locator('#extensions-settings-button > .drawer-toggle');
            const imageDrawer = page.locator('#sd_container .inline-drawer').first();
            const textarea = page.locator('#sd_prompt_prefix');
            const input = page.locator('#extension_search');

            await imageDrawer.locator(':scope > .inline-drawer-header .inline-drawer-icon').click();
            await textarea.fill('First line\nSecond line\nThird line\nFourth line');
            const initialHeight = await textarea.evaluate(node => node.clientHeight);
            expect(initialHeight).toBeGreaterThan(3);

            // The navbar's fallback also visits hidden textarea descendants when reopened.
            await imageDrawer.locator(':scope > .inline-drawer-content').evaluate(content => {
                content.insertAdjacentHTML('beforeend', '<div hidden><textarea id="hidden_height_fixture" class="autoSetHeight">Hidden</textarea></div>');
            });
            const hiddenTextarea = page.locator('#hidden_height_fixture');
            await input.fill('regex');
            await expect(imageDrawer).toBeHidden();
            await toggle.click();
            await expect(input).toBeHidden();
            await toggle.click();
            await expect(input).toBeVisible();
            await expect(imageDrawer).toBeHidden();
            await expect.poll(() => textarea.evaluate(node => node.style.height)).toBe('3px');

            await input.fill('');
            await expect(imageDrawer.locator(':scope > .inline-drawer-content')).toBeVisible();
            await expect(textarea).toHaveValue('First line\nSecond line\nThird line\nFourth line');
            await expect.poll(() => textarea.evaluate(node => parseFloat(node.style.height))).toBeGreaterThan(3);
            await expect.poll(() => textarea.evaluate(node => node.clientHeight)).toBeGreaterThanOrEqual(initialHeight);
            await expect(hiddenTextarea).toBeHidden();
            await expect.poll(() => hiddenTextarea.evaluate(node => node.style.height)).toBe('3px');
        });

        test('leaves native field-sizing textareas alone when filtering', async ({ page }) => {
            expect(await page.evaluate(() => CSS.supports('field-sizing', 'content'))).toBe(true);
            const imageDrawer = page.locator('#sd_container .inline-drawer').first();
            const textarea = page.locator('#sd_prompt_prefix');
            const input = page.locator('#extension_search');
            await imageDrawer.locator(':scope > .inline-drawer-header .inline-drawer-icon').click();
            await textarea.evaluate(node => node.style.height = '200px');

            await input.fill('regex');
            await expect(imageDrawer).toBeHidden();
            await input.fill('');
            await expect(textarea).toBeVisible();
            await expect.poll(() => textarea.evaluate(node => node.style.height)).toBe('200px');
        });

        test('matches themed titles and refreshes late panels on focus and input', async ({ page }) => {
            const assets = page.locator('#assets_container .inline-drawer').first();
            const regex = page.locator('#regex_container .inline-drawer').first();
            const input = page.locator('#extension_search');
            await assets.locator(':scope > .inline-drawer-header > b').evaluate(label => {
                label.textContent = 'Weather';
                label.style.background = 'linear-gradient(red, blue)';
                label.style.backgroundClip = 'text';
                label.style.color = 'transparent';
            });
            await assets.locator(':scope > .inline-drawer-header').evaluate(header => header.style.filter = 'drop-shadow(1px 1px 2px black) saturate(1.2)');
            await input.fill('weather');
            await expect(assets).toBeVisible();
            await expect(regex).toBeHidden();

            await input.evaluate(node => node.blur());
            await page.locator('#extensions_settings2').evaluate(column => {
                column.insertAdjacentHTML('beforeend', '<div id="late_fixture" class="inline-drawer"><div class="inline-drawer-header"><strong>Late panel</strong></div></div>');
            });
            const late = page.locator('#late_fixture');
            await input.focus();
            await expect(late).toBeHidden();

            await input.fill('late');
            await expect(late).toBeVisible();
            await expect(assets).toBeHidden();
            await input.fill('');
            await expect(late).toBeVisible();
            await expect(assets).toBeVisible();
            await expect(regex).toBeVisible();
        });
    });
}
