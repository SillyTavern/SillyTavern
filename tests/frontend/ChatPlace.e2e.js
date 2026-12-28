import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const PORTRAIT = { width: 412, height: 860 };
const LANDSCAPE = { width: 860, height: 412 };

test.use({ viewport: PORTRAIT });
test.beforeEach(async ({ page }) => {
    // A fresh account would be asked for its name before the app is ready.
    await page.route('**/api/settings/get', async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify({ ...JSON.parse(data.settings), firstRun: false }) } });
    });
    await testSetup.awaitST({ page });
});

/** Adds messages of different lengths, in which every word is unique, and scrolls to a part of the chat. */
async function openLongChat(page, part) {
    // The last thing the welcome screen adds. Later, it would change where the chat ends.
    await expect(page.locator('#chat .welcomePanel ~ .smallSysMes')).toBeVisible();
    await page.evaluate(async (part) => {
        const { chat, addOneMessage } = await import('./script.js');
        for (let i = 0; i < 40; i++) {
            const paragraphs = Array.from({ length: [1, 4, 12, 2][i % 4] }, (_, p) =>
                Array.from({ length: 45 }, (_, w) => `w${(i * 12 + p) * 45 + w}`).join(' '));
            const message = { name: 'Test', is_user: i % 2 === 0, send_date: new Date().toISOString(), mes: paragraphs.join('\n\n'), extra: {} };
            chat.push(message);
            addOneMessage(message, { scroll: false });
        }
        const element = document.getElementById('chat');
        element.scrollTop = (element.scrollHeight - element.clientHeight) * part;
    }, part);
    // The place is remembered shortly after scrolling ends.
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(400);
}

/** The number of the first word in view, and how far the chat is from its end. */
const place = (page) => page.evaluate(() => {
    const chat = document.getElementById('chat');
    const { top } = chat.getBoundingClientRect();
    const range = document.createRange();
    const texts = document.createTreeWalker(chat, NodeFilter.SHOW_TEXT);
    const fromEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
    while (texts.nextNode()) {
        for (const match of texts.currentNode.textContent.matchAll(/\bw(\d+)/g)) {
            range.setStart(texts.currentNode, match.index);
            range.setEnd(texts.currentNode, match.index + match[0].length);
            if (range.getBoundingClientRect().bottom > top) return { word: Number(match[1]), fromEnd };
        }
    }
    return { word: -1, fromEnd };
});

test('keeps what is being read in view when the screen is turned', async ({ page }) => {
    await openLongChat(page, 0.5);
    const { word } = await place(page);
    expect(word).toBeGreaterThan(0);

    await page.setViewportSize(LANDSCAPE);
    // A line in landscape holds up to about twenty of the words.
    await expect.poll(async () => Math.abs((await place(page)).word - word)).toBeLessThan(25);
    await page.setViewportSize(PORTRAIT);
    await expect.poll(async () => Math.abs((await place(page)).word - word)).toBeLessThan(25);
});

test('stays at the end of the chat when the screen is turned', async ({ page }) => {
    await openLongChat(page, 1);
    for (const size of [LANDSCAPE, PORTRAIT]) {
        await page.setViewportSize(size);
        await expect.poll(async () => (await place(page)).fromEnd).toBeLessThan(5);
    }
});
