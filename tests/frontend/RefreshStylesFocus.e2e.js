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
});

async function openPage(page) {
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding') || document.getElementById('dynamic-styles'));
    const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
    if (await welcome.count()) {
        await welcome.getByRole('textbox').fill('Focus test user');
        await welcome.locator('.popup-button-ok').click();
    }
    await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
}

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
    await openPage(page);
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
    await openPage(page);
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

test('a missing sheet recovers its original focus order exactly once', async ({ page }) => {
    // Disabling a failed link leaves it out of document.styleSheets at startup.
    await page.addInitScript(() => {
        document.addEventListener('error', event => {
            if (event.target instanceof HTMLLinkElement && event.target.href.endsWith('/css/user.css')) {
                event.target.disabled = true;
            }
        }, true);
    });
    await page.route('**/css/user.css', route => route.fulfill({ status: 404 }), { times: 1 });
    await openPage(page);
    const link = page.locator('link[href="css/user.css"]');
    await expect(link).toHaveJSProperty('sheet', null);
    const before = await snapshot(page);
    await link.evaluate(link => new Promise(resolve => {
        link.addEventListener('load', resolve, { once: true });
        link.disabled = false;
    }));
    await page.route('**/css/user.css?*', route => route.fulfill({
        contentType: 'text/css', body: '.recovered-test:hover { color: teal; }',
    }));
    const button = page.locator('#refresh_styles');
    for (let i = 0; i < 2; i++) {
        await button.evaluate(button => button.click());
        await expect(button).toBeEnabled();
        expect(await snapshot(page)).toEqual({
            ...before,
            count: before.count + 1,
            markers: ['.recovered-test:focus-visible { color: teal; }', '.inline-test:focus-visible { color: coral; }'],
        });
    }
});

test('a source namespace does not prevent reloading other focus rules', async ({ page }) => {
    await openPage(page);
    const before = await snapshot(page);
    await page.route('**/css/user.css?*', route => route.fulfill({
        contentType: 'text/css',
        body: `@namespace svg url("http://www.w3.org/2000/svg");
            svg|a:hover { fill: red; }
            .new-test:hover { color: green; }`,
    }));
    const button = page.locator('#refresh_styles');
    await button.evaluate(button => button.click());
    await expect(button).toBeEnabled();
    expect(await snapshot(page)).toEqual({
        ...before,
        markers: ['.new-test:focus-visible { color: green; }', '.inline-test:focus-visible { color: coral; }'],
    });
});

test('a late stylesheet failure leaves generated focus rules unchanged', async ({ page }) => {
    await openPage(page);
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
    await openPage(page);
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
