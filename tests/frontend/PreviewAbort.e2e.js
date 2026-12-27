import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test('Stop still reaches the original controller after a prompt preview', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.waitForFunction(() => {
        const { eventSource, eventTypes } = SillyTavern.getContext();
        return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
    });

    const result = await page.evaluate(async () => {
        const host = await import('/script.js');
        await host.newAssistantChat({ temporary: true });
        const controller = new AbortController();
        host.setExternalAbortController(controller);
        await host.Generate('normal', {}, true);
        const beforeStop = controller.signal.aborted;
        host.stopGeneration();
        return { beforeStop, afterStop: controller.signal.aborted };
    });
    expect(result).toEqual({ beforeStop: false, afterStop: true });
});
