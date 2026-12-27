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

        if (width === 1280) {
            test('keeps hovered titles searchable and keyboard accessible', async ({ page }) => {
                const header = page.locator('#assets_container .inline-drawer-header');
                const input = page.locator('#extension_search');
                const result = page.locator('#extension_search_results button');
                await page.addStyleTag({ content: '#assets_container .inline-drawer-header { transition: none !important; }' });
                await header.locator('b').first().evaluate(label => label.textContent = 'Weather');
                await input.focus();
                await header.hover();
                await expect(header).toHaveCSS('filter', 'brightness(1.5)');
                await input.fill('Weather');
                await expect(result).toHaveText(['Weather']);
                await header.hover();
                await expect(header).toHaveCSS('filter', 'brightness(1.5)');
                await result.press('Enter');
                await expect(header).toBeFocused();

                for (const filter of ['brightness(0)', 'blur(4px)', 'opacity(0)', 'brightness(150%) blur(4px)', 'opacity(0) brightness(150%)']) {
                    await header.evaluate((node, value) => { node.style.filter = value; }, filter);
                    await input.fill('Weather');
                    await expect(result).toHaveCount(0);
                    await header.evaluate(node => node.style.removeProperty('filter'));
                    await expect(result).toHaveText(['Weather']);
                }
            });
        }

        test('does not copy or match masked text in a drawer header', async ({ page }) => {
            await page.addStyleTag({ content: '.fixture-mask { -webkit-text-security: disc; } .fixture-clip { clip-path: inset(100%); }' });
            await page.locator('#assets_container .inline-drawer-header').evaluate(header => {
                header.innerHTML = '<b>Weather<span class="fixture-mask">MaskedFixture</span></b><span class="fixture-clip">ClippedFixture</span>';
            });
            const input = page.locator('#extension_search');
            const results = page.locator('#extension_search_results button');
            await input.fill('Weather');
            await expect(results).toHaveText(['Weather']);
            await input.fill('Fixture');
            await expect(results).toHaveCount(0);
            for (const mask of ['fixture-mask', 'fixture-clip']) {
                await page.locator('#assets_container b').first().evaluate((label, name) => { label.className = name; }, mask);
                await input.fill('Weather');
                await expect(results).toHaveCount(0);
                await page.locator('#assets_container b').first().evaluate(label => label.removeAttribute('class'));
                await expect(results).toHaveText(['Weather']);
            }
        });

        test('searches headers in both columns and focuses a match without expanding it', async ({ page }) => {
            const input = page.locator('#extension_search');
            const results = page.locator('#extension_search_results button');
            const headers = page.locator('#assets_container .inline-drawer-header, #regex_container .inline-drawer-header');
            await expect(headers).toHaveCount(2);
            await headers.evaluateAll(nodes => {
                for (const header of nodes) header.querySelector('b').append(' Fixture');
                nodes[0].insertAdjacentHTML('beforeend', '<span hidden>Private</span><textarea>Private</textarea>');
            });
            await input.fill('private');
            await expect(results).toHaveCount(0);
            await input.fill('fixture');
            await expect(results).toHaveCount(2);
            await headers.first().evaluate(header => header.querySelector('b').replaceChildren('Renamed'));
            await expect(results).toHaveCount(1);
            await results.first().click();
            await expect(headers.last()).toBeFocused();
            await expect(headers.last()).toBeInViewport();
            await expect(page.locator('#regex_container .inline-drawer-content')).toBeHidden();
            await input.press('Escape');
            await expect(input).toHaveValue('');
            await expect(input).toBeVisible();
        });
    });
}
