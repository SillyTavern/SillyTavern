import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

/**
 * Scans constant entries without a chat and returns the content of those that end up in the prompt.
 * The winner of a group is prioritized in these tests, so no random roll is involved.
 * @param {import('@playwright/test').Page} page
 * @param {object[]} entries Entries in the order they are scanned
 * @returns {Promise<string[]>} Content of the activated entries
 */
async function scan(page, entries) {
    return page.evaluate(async (entries) => {
        const { eventSource, event_types } = await import('./scripts/events.js');
        const { checkWorldInfo, world_info_position } = await import('./scripts/world-info.js');

        eventSource.once(event_types.WORLDINFO_ENTRIES_LOADED, ({ globalLore }) => {
            // Entries are scanned by descending order
            globalLore.push(...entries.map((entry, index) => ({ world: 'Book', uid: index, order: 100 - index, position: world_info_position.before, constant: true, ...entry })));
        });
        const activated = await checkWorldInfo([], 4096, true);
        return Array.from(activated.allActivatedEntries, entry => entry.content);
    }, entries);
}

test('an entry that loses in two shared inclusion groups does not remove another entry', async ({ page }) => {
    const winner = { group: 'outfit,weather', groupOverride: true, content: 'Winner.' };
    const loser = { group: 'outfit,weather', content: 'Loser.' };
    const ungrouped = { content: 'Ungrouped.' };

    // The second removal of the loser used to take the last candidate instead
    expect(await scan(page, [ungrouped, loser, winner])).toEqual(['Ungrouped.', 'Winner.']);
    expect(await scan(page, [winner, loser, ungrouped])).toEqual(['Winner.', 'Ungrouped.']);
});

test('an activated entry keeps each of its inclusion groups closed in later scans', async ({ page }) => {
    const winner = { group: 'outfit,weather', groupOverride: true, content: 'Winner.' };
    const loser = { group: 'outfit', content: 'Loser.' };

    // With recursive scanning, which is on by default, the loser is a candidate again in the next scan
    expect(await scan(page, [winner, loser])).toEqual(['Winner.']);
});
