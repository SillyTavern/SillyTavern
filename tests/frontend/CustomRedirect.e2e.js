import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const recovery = 'The Custom endpoint redirected the request. SillyTavern blocked the redirect to protect your key. Use the final API base URL from your provider, select the key again and update your connection profile.';

for (const [code, expected] of [
    ['CUSTOM_REDIRECT', 'Translated recovery instructions'],
    ['PROVIDER_ERROR', recovery],
]) {
    test(`Chat Completion error translation for ${code}`, async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('language', 'de-de'));
        await page.route('**/locales/de-de.json', route => route.fulfill({ json: { [recovery]: 'Translated recovery instructions' } }));
        await testSetup.awaitST({ page });
        await page.evaluate(async error => {
            const { tryParseStreamingError } = await import(new URL('/scripts/openai.js', location.href).href);
            tryParseStreamingError(new Response(null, { status: 502 }), JSON.stringify({ error }));
        }, { code, message: recovery });
        await expect(page.locator('#toast-container .toast-error .toast-message')).toHaveText([expected]);
    });
}
