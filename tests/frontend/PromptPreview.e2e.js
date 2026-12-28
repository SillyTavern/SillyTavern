import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('a newer debounced prompt preview supersedes one waiting for generation', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });

    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    const fixture = await page.evaluateHandle(async () => {
        const host = await import('/script.js');
        const { PromptManager } = await import('/scripts/PromptManager.js');
        const { debounce_timeout } = await import('/scripts/constants.js');
        host.changeMainAPI('openai');
        host.setSendButtonState(true);
        const manager = new PromptManager();
        const counts = { previews: 0, renders: 0 };
        manager.tryGenerate = async () => { counts.previews++; };
        manager.renderPromptManager = async () => { counts.renders++; };
        manager.renderPromptManagerListItems = async () => {};
        manager.makeDraggable = () => {};
        manager.renderDebounced();
        manager.render(false);
        return { manager, counts, delay: debounce_timeout.relaxed };
    });

    const delay = await fixture.evaluate(({ delay }) => delay);
    await page.clock.runFor(delay + 100);
    await fixture.evaluate(async ({ manager }) => {
        manager.renderDebounced();
        (await import('/script.js')).setSendButtonState(false);
    });
    await page.clock.runFor(delay + 200);
    expect(await fixture.evaluate(({ counts }) => counts)).toEqual({ previews: 1, renders: 2 });
});
