import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('externally activated entries keep their lorebook priority and content', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { eventSource, event_types } = await import('./scripts/events.js');
        const { getTokenCountAsync } = await import('./scripts/tokenizers.js');
        const { checkWorldInfo, world_info_budget, world_info_position } = await import('./scripts/world-info.js');

        // Entry IDs are local to a book. The two entries deliberately share one.
        const regular = { world: 'First book', uid: 0, order: 100, position: world_info_position.before, constant: true, content: 'Regular entry.' };
        const external = { world: 'Second book', uid: 0, order: 10, position: world_info_position.before, content: 'Original entry.' };
        const override = { ...external, content: 'External override.' };
        async function scan(maxContext) {
            eventSource.once(event_types.WORLDINFO_ENTRIES_LOADED, ({ globalLore }) => {
                globalLore.push(external, regular);
            });
            await eventSource.emit(event_types.WORLDINFO_FORCE_ACTIVATE, [override]);
            return checkWorldInfo([], maxContext, true);
        }

        const full = await scan(4096);
        // An entry fits only when its token count is strictly below the budget.
        const singleEntryTokens = Math.max(await getTokenCountAsync(regular.content + '\n'), await getTokenCountAsync(override.content + '\n'));
        const limited = await scan(Math.ceil((singleEntryTokens + 1) * 100 / world_info_budget));
        return { contents: Array.from(full.allActivatedEntries, entry => entry.content), limitedPrompt: limited.worldInfoBefore };
    });

    expect(result.limitedPrompt).toBe('Regular entry.');
    expect(result.contents).toEqual(['Regular entry.', 'External override.']);
});
