import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const cases = [
    ['Hello, world. I am from', 'I am from'],
    ['Hello, world! I am from', 'I am from'],
    ['Hello, world? I am from', 'I am from'],
    ['Hello, world\nI am from', 'I am from'],
    ['Hello, world!I am from. Bye', 'I am from. Bye'],
    ['"Hello!" she said. Bye', 'she said. Bye'],
    ['One.\n\nTwo. Three', 'Two. Three'],
    ['你好。我来自', '我来自'],
    ['\nHello. Bye', 'Bye'],
    ['no sentence end', 'no sentence end'],
    ['Only one sentence.', ''],
    ['', ''],
];

test('trimToStartSentence drops the first sentence, whatever ends it', async ({ page }) => {
    await testSetup.awaitST({ page });
    const results = await page.evaluate(async inputs => {
        const { trimToStartSentence } = await import('/scripts/utils.js');
        return inputs.map(input => trimToStartSentence(input));
    }, cases.map(([input]) => input));
    expect(results).toEqual(cases.map(([, expected]) => expected));
});
