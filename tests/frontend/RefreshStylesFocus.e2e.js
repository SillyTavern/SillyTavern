import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(async ({ page }) => {
    await page.route('/', async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace('</head>', `
            <style>.inline-test:hover { color: coral; }</style>
            <link rel="stylesheet" href="/scripts/extensions/test-focus.css">
            </head>`);
        await route.fulfill({ response, body });
    });
    await page.route('**/scripts/extensions/test-focus.css', route => route.fulfill({
        contentType: 'text/css', body: '.extension-test:hover { color: red; }',
    }));
    await page.route('**/css/user.css', route => route.fulfill({
        contentType: 'text/css', body: '.old-test:hover { color: blue; }',
    }));
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding') || document.getElementById('dynamic-styles'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('Focus test user');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
});

async function snapshot(page) {
    return page.evaluate(() => {
        const read = id => Array.from(document.getElementById(id).sheet.cssRules, rule => rule.cssText);
        const styles = read('dynamic-styles');
        return {
            count: styles.length,
            others: styles.filter(text => !text.includes('-test:focus-visible')),
            markers: styles.filter(text => text.includes('-test:focus-visible')),
            extensions: read('dynamic-extension-styles'),
        };
    });
}

test('replaces only the refreshed focus rules, including on repeated reloads', async ({ page }) => {
    const before = await snapshot(page);
    expect(before.markers).toEqual(['.old-test:focus-visible { color: blue; }', '.inline-test:focus-visible { color: coral; }']);
    expect(before.extensions).toContain('.extension-test:focus-visible { color: red; }');
    await page.route('**/css/user.css?*', route => route.fulfill({
        contentType: 'text/css', body: '.new-test:hover { color: green; }',
    }));
    const button = page.locator('#refresh_styles');
    for (let i = 0; i < 3; i++) {
        await button.evaluate(button => button.click());
        await expect(button).toBeEnabled();
        expect(await snapshot(page)).toEqual({
            ...before,
            markers: ['.new-test:focus-visible { color: green; }', '.inline-test:focus-visible { color: coral; }'],
        });
    }
});

test('an opaque import does not block reloading user styles or readable imports', async ({ page }) => {
    const before = await snapshot(page);
    await page.route('https://styles.invalid/remote.css', route => route.fulfill({
        contentType: 'text/css', body: ':root { --remote-test: loaded; }',
    }));
    await page.route('**/css/local.css', route => route.fulfill({
        contentType: 'text/css', body: '.local-test:hover { color: teal; }',
    }));
    await page.route('**/css/user.css?*', route => route.fulfill({
        contentType: 'text/css',
        body: `@import url("https://styles.invalid/remote.css");
            @import url("local.css") screen;
            .new-test:hover { color: green; }`,
    }));

    const button = page.locator('#refresh_styles');
    await button.evaluate(button => button.click());
    await expect(button).toBeEnabled();
    await expect(page.locator('html')).toHaveCSS('--remote-test', 'loaded');
    expect(await snapshot(page)).toEqual({
        ...before,
        count: before.count + 1,
        markers: [
            expect.stringMatching(/^@media screen \{\s+\.local-test:focus-visible \{ color: teal; \}\s+\}$/),
            '.new-test:focus-visible { color: green; }',
            '.inline-test:focus-visible { color: coral; }',
        ],
    });
});

test('a late stylesheet failure leaves generated focus rules unchanged', async ({ page }) => {
    const before = await snapshot(page);
    await page.route('**/css/user.css?*', route => route.fulfill({
        contentType: 'text/css', body: '.staged-test:hover { color: purple; }',
    }));
    let hold;
    const pending = new Promise(resolve => hold = resolve);
    await page.route('**/css/macros.css?*', route => hold(route));
    const button = page.locator('#refresh_styles');
    await button.evaluate(button => button.click());
    const blocked = await pending;
    await page.waitForFunction(() => document.querySelector('link[href*="user.css?"]')?.sheet?.cssRules.length);
    await expect(button).toBeDisabled();
    const staged = await snapshot(page);
    await blocked.abort();
    await expect(button).toBeEnabled();
    const after = await snapshot(page);
    expect(staged).toEqual(before);
    expect(after).toEqual(before);
});

test('a source can lose all hover rules and gain them again in its old position', async ({ page }) => {
    const before = await snapshot(page);
    const button = page.locator('#refresh_styles');
    let body = '.old-test { color: blue; }';
    await page.route('**/css/user.css?*', route => route.fulfill({ contentType: 'text/css', body }));
    await button.evaluate(button => button.click());
    await expect(button).toBeEnabled();
    expect(await snapshot(page)).toEqual({ ...before, count: before.count - 1, markers: before.markers.slice(1) });

    body = '.old-test:hover { color: blue; }';
    await button.evaluate(button => button.click());
    await expect(button).toBeEnabled();
    expect(await snapshot(page)).toEqual(before);
});
