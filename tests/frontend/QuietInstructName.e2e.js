import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('quiet character prompts use the requested instruct name', async ({ page }) => {
    const prompt = await page.evaluate(async () => {
        const { Generate, changeMainAPI, eventSource, event_types } = await import('./script.js');
        const { power_user } = await import('./scripts/power-user.js');
        const { names_behavior_types } = await import('./scripts/instruct-mode.js');
        changeMainAPI('textgenerationwebui');
        Object.assign(power_user.instruct, {
            enabled: true, macro: true, wrap: true, names_behavior: names_behavior_types.ALWAYS,
            last_output_sequence: 'Speaker={{name}}',
        });
        let result;
        eventSource.once(event_types.GENERATE_AFTER_COMBINE_PROMPTS, data => { result = data.prompt; });
        await Generate('quiet', { quiet_prompt: 'Say hello', quietToLoud: true, quietName: 'TestSpeaker' }, true);
        return result;
    });
    expect(prompt).toContain('Speaker=TestSpeaker');
    expect(prompt).toContain('TestSpeaker:');
});
