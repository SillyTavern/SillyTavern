import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(async ({ page }) => {
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        data.settings = JSON.stringify(settings);
        await route.fulfill({ response, json: data });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: {} }));
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = window.SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });
});

test('counts inline words, block boundaries and summaries without changing the message', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { countRenderedWords } = await import('/scripts/utils.js');
        const element = document.createElement('div');
        element.innerHTML = 'sun<b>light</b><br>moon<p>stars</p><script>ignored text</script><style>ignored text</style>'
            + '<details open><summary>more</summary>sky<details><summary>clouds</summary>hidden words</details></details>';
        const before = element.innerHTML;
        const count = countRenderedWords(element);
        return { count, unchanged: before === element.innerHTML };
    });
    expect(result).toEqual({ count: 6, unchanged: true });
});

test('counts numbers and alphanumeric words once and skips punctuation', async ({ page }) => {
    const count = await page.evaluate(async () => {
        const { countRenderedWords } = await import('/scripts/utils.js');
        const element = document.createElement('div');
        element.textContent = 'Room 12, floor ３. ٤٢! … 3.14 A1';
        return countRenderedWords(element);
    });
    expect(count).toBe(7);
});

test('falls back to whitespace when word segmentation is unavailable', async ({ page }) => {
    const count = await page.evaluate(async () => {
        const { countRenderedWords } = await import('/scripts/utils.js');
        const element = document.createElement('div');
        element.innerHTML = 'sun<b>light</b><br>moon   stars';
        const segmenter = Intl.Segmenter;
        try {
            Intl.Segmenter = undefined;
            return countRenderedWords(element);
        } finally {
            Intl.Segmenter = segmenter;
        }
    });
    expect(count).toBe(3);
});

test('updates the displayed count when details open and close', async ({ page }) => {
    await page.evaluate(async () => {
        const { newAssistantChat, addOneMessage, chat } = await import('/script.js');
        await newAssistantChat({ temporary: true });
        const message = {
            name: 'Assistant',
            is_user: false,
            is_system: false,
            send_date: new Date().toISOString(),
            mes: '<details><summary>More</summary>Two words</details>',
            extra: {},
        };
        chat.push(message);
        addOneMessage(message);
        const setting = document.getElementById('messageWordsEnabled');
        setting.checked = true;
        setting.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const message = page.locator('#chat .mes').last();
    await expect(page.locator('#chat .mes').first().locator('.wordCounterDisplay')).toBeEmpty();
    const count = message.locator('.wordCounterDisplay');
    const summary = message.locator('.mes_text summary');
    await expect(count).toHaveText('1w');
    await summary.click();
    await expect(count).toHaveText('3w');
    await summary.click();
    await expect(count).toHaveText('1w');
});
