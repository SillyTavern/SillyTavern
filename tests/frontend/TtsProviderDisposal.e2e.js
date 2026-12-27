import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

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
});

test('discarding a provider stops Extras discovery even while readiness is pending', async ({ page }) => {
    const remaining = await page.evaluate(async () => {
        const { SileroTtsProvider } = await import('/scripts/extensions/tts/silerotts.js');
        const { XTTSTtsProvider } = await import('/scripts/extensions/tts/xtts.js');
        const pending = new Set();
        const start = window.setInterval;
        const stop = window.clearInterval;
        try {
            window.setInterval = (...args) => {
                const id = start(...args);
                pending.add(id);
                return id;
            };
            window.clearInterval = id => {
                pending.delete(id);
                stop(id);
            };
            for (const Provider of [SileroTtsProvider, XTTSTtsProvider]) {
                const provider = new Provider();
                provider.checkReady = async () => {};
                const loaded = provider.loadSettings({});
                provider.dispose?.();
                await loaded;
            }
            return pending.size;
        } finally {
            window.setInterval = start;
            window.clearInterval = stop;
            for (const id of pending) stop(id);
        }
    });
    expect(remaining).toBe(0);
});

test('a discarded OpenAI provider stops watching the voice map', async ({ page }) => {
    const updates = await page.evaluate(async () => {
        const { OpenAITtsProvider } = await import('/scripts/extensions/tts/openai.js');
        const map = document.getElementById('tts_voicemap_block');
        const provider = new OpenAITtsProvider();
        provider.checkReady = async () => {};
        provider.updateInstructionsUI = () => {};
        let count = 0;
        provider.populateCharacterInstructions = () => count++;
        await provider.loadSettings({ model: 'gpt-4o-mini-tts' });
        const child = document.createElement('span');
        map.append(child);
        await Promise.resolve();
        const active = count;
        provider.dispose?.();
        child.remove();
        await Promise.resolve();
        return [active, count];
    });
    expect(updates).toEqual([1, 1]);
});
