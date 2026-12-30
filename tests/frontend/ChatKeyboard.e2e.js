import { devices, expect, test } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.use({ ...devices['Pixel 5'], viewport: { width: 375, height: 800 } });

test.beforeEach(async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    await page.evaluate(async () => {
        const chat = document.getElementById('chat');
        const image = new Image();
        image.className = 'mes_img';
        image.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="150" height="670"></svg>';
        await image.decode();
        // Enough images to clamp the scroll position if the images shrink even for one frame.
        const images = Array.from({ length: 18 }, () => image.cloneNode());
        await Promise.all(images.map(img => img.decode()));
        const message = document.createElement('p');
        message.textContent = 'Reading here';
        const rest = document.createElement('div');
        rest.style.minHeight = '840px';
        chat.replaceChildren(...images, message, rest);
        document.getElementById('send_textarea').focus();
        chat.scrollTop = message.getBoundingClientRect().top - chat.getBoundingClientRect().top - 50;
    });
});

// Simulate the keyboard resizing the layout viewport, then let ResizeObserver run.
async function resize(page, height) {
    await page.setViewportSize({ width: 375, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('opening and closing the keyboard keeps the same message and image size', async ({ page }) => {
    const message = page.getByText('Reading here', { exact: true });
    const image = page.locator('#chat .mes_img').first();
    const top = (await message.boundingBox()).y;
    const height = (await image.boundingBox()).height;
    await expect(message).toBeInViewport();

    await resize(page, 730);
    await resize(page, 500);
    expect((await image.boundingBox()).height).toBe(height);
    expect((await message.boundingBox()).y).toBeCloseTo(top, 0);

    await page.locator('#send_textarea').blur();
    await resize(page, 800);
    expect((await message.boundingBox()).y).toBeCloseTo(top, 0);
});

test('a chat at the bottom stays there when the keyboard opens', async ({ page }) => {
    const chat = page.locator('#chat');
    await chat.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await resize(page, 500);
    expect(await chat.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1);
});

test('the keyboard keeps a message editor in view', async ({ page }) => {
    await page.getByText('Reading here', { exact: true }).evaluate(message => {
        const editor = document.createElement('textarea');
        editor.id = 'curEditTextarea';
        editor.className = 'edit_textarea';
        message.replaceWith(editor);
        editor.focus();
        const chat = document.getElementById('chat');
        chat.scrollTop += editor.getBoundingClientRect().bottom - chat.getBoundingClientRect().bottom + 50;
    });
    const editor = page.locator('#curEditTextarea');
    await expect(editor).toBeInViewport();
    await resize(page, 500);
    await expect(editor).toBeInViewport();
});

test('turning the device releases the portrait image limit', async ({ page }) => {
    await resize(page, 500);
    await page.setViewportSize({ width: 800, height: 375 });
    await expect(page.locator('#chat .mes_img').first()).toHaveCSS('max-height', '150px');
});

test('the image limit follows the viewport again after blur even if the toolbar stays visible', async ({ page }) => {
    await resize(page, 500);
    await page.locator('#send_textarea').blur();
    await resize(page, 750);
    await expect(page.locator('#chat .mes_img').first()).toHaveCSS('max-height', '300px');
});
