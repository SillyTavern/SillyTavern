import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('the connection for memories has the settings of all profiles in a stack', async ({ page }) => {
    const request = await page.evaluate(async () => {
        const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
        const { connectionManager } = window.SillyTavern.getContext().extensionSettings;
        const before = connectionManager.profiles;
        try {
            connectionManager.profiles = [
                { id: 'base', name: 'Base', mode: 'cc', api: 'openrouter', model: 'base/model', values: { temperature: 1, 'reasoning-effort': 'high' }, stack: [{ id: 'link', profileId: 'calm' }] },
                { id: 'calm', name: 'Calm', mode: 'cc', partial: true, model: 'small/model', values: { temperature: 0.25 } },
            ];
            return (await ConnectionManagerRequestService.getConnectionRequest('base', { reasoning_effort: 'min' })).request;
        } finally {
            connectionManager.profiles = before;
        }
    });
    expect(request).toMatchObject({ chat_completion_source: 'openrouter', model: 'small/model', temperature: 0.25 });
    expect(request.reasoning_effort).not.toBe('high');
});
