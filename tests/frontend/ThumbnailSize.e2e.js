import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const cases = [
    // [width, height, maxWidth, maxHeight], [expected width, expected height]
    [[1000, 500, 800, 200], [400, 200]],
    [[500, 1000, 200, 800], [200, 400]],
    [[1000, 800, 160, 90], [113, 90]],
    [[1920, 1080, 160, 90], [160, 90]],
    [[1000, 500, 300, 300], [300, 150]],
    [[100, 50, 300, 300], [100, 50]],
    [[1000, 500, null, null], [1000, 500]],
    [[1000, 500, 200, null], [200, 100]],
    [[1000, 500, null, 100], [200, 100]],
    [[5000, 2, 100, 100], [100, 1]],
];

test('calculateThumbnailSize keeps the aspect ratio inside both limits', async ({ page }) => {
    await testSetup.awaitST({ page });
    const results = await page.evaluate(async inputs => {
        const { calculateThumbnailSize } = await import('/scripts/utils.js');
        return inputs.map(input => {
            const { thumbnailWidth, thumbnailHeight } = calculateThumbnailSize(...input);
            return [thumbnailWidth, thumbnailHeight];
        });
    }, cases.map(([input]) => input));
    expect(results).toEqual(cases.map(([, expected]) => expected));
});
