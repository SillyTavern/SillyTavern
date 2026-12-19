import { test, expect } from '@playwright/test';
import { mockDecisionServer, mockWriter, createCharacters, deleteTestData, setupDecisions } from './decision-test-utils.js';

test.beforeEach(setupDecisions);

/** Yes for a condition with "YES" in it */
const answerByText = question => ({ type: 'noul', noul: question.instructions.includes('YES') ? 0.9 : 0.1 });

/**
 * Scans entries that belong to no saved lorebook.
 * @param {import('@playwright/test').Page} page Page
 * @param {object[]} entries Entries
 * @param {{chat?: string[], dryRun?: boolean, settings?: object, decisions?: object}} [options] Chat, newest first, and settings
 */
async function scan(page, entries, { chat = ['Alice: newest', 'Bob: older'], dryRun = false, settings = {}, decisions = {} } = {}) {
    return await page.evaluate(async ({ entries, chat, dryRun, settings, decisions }) => {
        const { eventSource, event_types } = await import('./scripts/events.js');
        const { checkWorldInfo, newWorldInfoEntryTemplate, updateWorldInfoSettings } = await import('./scripts/world-info.js');
        const { getDecisionSettings } = await import('./scripts/extensions/decision-models/settings.js');
        updateWorldInfoSettings({ world_info_depth: 2, world_info_recursive: false, world_info_min_activations: 0, world_info_use_group_scoring: false, ...settings });
        Object.assign(getDecisionSettings().worldInfo, decisions);
        eventSource.once(event_types.WORLDINFO_ENTRIES_LOADED, ({ globalLore }) => {
            globalLore.push(...entries.map((x, uid) => ({ ...structuredClone(newWorldInfoEntryTemplate), world: 'Book', uid, order: 100 - uid, content: `Entry ${uid}`, ...x })));
        });
        const result = await checkWorldInfo(chat, 8192, dryRun);
        return { contents: Array.from(result.allActivatedEntries, x => x.content), isAborted: result.isAborted ?? false, report: SillyTavern.getContext().decisions.getWorldInfoReport() };
    }, { entries, chat, dryRun, settings, decisions });
}

const condition = (text, other = {}) => ({ decisionMode: 'decision', decisionCondition: text, ...other });

test.describe('World Info conditions', () => {
    test('one request for all entries, without their content, and no keyword needed', async ({ page }) => {
        const requests = await mockDecisionServer(page, answerByText);
        const { contents, report } = await scan(page, [condition('YES first'), { constant: true }, condition('no second'), condition('YES third')]);
        expect(contents).toEqual(['Entry 0', 'Entry 1', 'Entry 3']);
        expect(requests).toHaveLength(1);
        expect(requests[0].body.state).toEqual({ messages: ['Bob: older', 'Alice: newest'] });
        expect(Object.values(requests[0].body.questions).map(x => x.instructions)).toEqual(['YES first', 'no second', 'YES third'].map(x => `Is this condition met? ${x}`));
        expect(JSON.stringify(requests[0].body)).not.toContain('Entry');
        expect(report).toMatchObject({ total: 3, met: 2, notMet: 1, unresolved: 0, activated: 2, requests: 1 });
    });

    test('entries without a condition are judged by their keywords or content', async ({ page }) => {
        const requests = await mockDecisionServer(page, answerByText);
        const entries = [
            condition('', { key: ['YES dome'], content: 'Old building' }),
            condition(' ', { key: ['dome'], content: 'YES' }),
            condition('', { key: [], content: 'YES, no keywords' }),
            condition('', { key: ['absent'], content: 'YES', decisionMode: 'keywordAndDecision' }),
            condition('', { key: [], content: '' }),
        ];
        const texts = index => Object.values(requests[index].body.questions).map(x => x.instructions.split('\n\n').at(-1));
        expect((await scan(page, entries)).contents).toEqual(['Old building', 'YES, no keywords']);
        expect(requests).toHaveLength(1);
        expect(texts(0)).toEqual(['Keywords: YES dome', 'Keywords: dome', 'Content: YES, no keywords']);

        expect((await scan(page, entries, { decisions: { fallback: 'content', fallbackPrompt: 'About {{user}}?\n\n{{entry}}' } })).contents).toEqual(['YES', 'YES, no keywords']);
        expect(texts(1)).toEqual(['Content: Old building', 'Content: YES', 'Content: YES, no keywords']);
        expect(Object.values(requests[1].body.questions)[0].instructions).toContain('About User?');

        const { contents, report } = await scan(page, entries, { decisions: { fallback: 'none' } });
        expect(contents).toEqual([]);
        expect(report).toMatchObject({ unresolved: 4, requests: 0, error: { code: 'no_condition' } });
        expect(requests).toHaveLength(2);
    });

    test('keywords decide first where they can', async ({ page }) => {
        const requests = await mockDecisionServer(page, answerByText);
        const { contents, report } = await scan(page, [
            { key: ['newest'], ...condition('YES and, match'), decisionMode: 'keywordAndDecision' },
            { key: ['newest'], ...condition('no and, match'), decisionMode: 'keywordAndDecision' },
            { key: ['absent'], ...condition('YES and, no match'), decisionMode: 'keywordAndDecision' },
            { key: [], ...condition('YES and, no keys'), decisionMode: 'keywordAndDecision' },
            { key: ['newest'], ...condition('no or, match'), decisionMode: 'keywordOrDecision' },
            { key: ['absent'], ...condition('YES or, no match'), decisionMode: 'keywordOrDecision' },
            { key: [], ...condition('YES or, no keys'), decisionMode: 'keywordOrDecision' },
            { key: ['newest'], keysecondary: ['absent'], ...condition('YES and, filter fails'), decisionMode: 'keywordAndDecision' },
        ]);
        expect(contents).toEqual(['Entry 0', 'Entry 4', 'Entry 5', 'Entry 6']);
        expect(requests).toHaveLength(1);
        expect(Object.values(requests[0].body.questions).map(x => x.instructions.replace('Is this condition met? ', ''))).toEqual(['YES and, match', 'no and, match', 'YES or, no match', 'YES or, no keys']);
        expect(report).toMatchObject({ total: 8, byKeyword: 4, met: 3, notMet: 1 });
    });

    test('nothing is asked for entries that other settings decide', async ({ page }) => {
        const requests = await mockDecisionServer(page, answerByText);
        const { contents } = await scan(page, [
            condition('YES', { disable: true }),
            condition('YES', { triggers: ['swipe'] }),
            condition('YES', { delay: 100 }),
            condition('YES', { delayUntilRecursion: 1 }),
            condition('YES', { content: '@@dont_activate\nhidden' }),
            condition('no', { constant: true }),
            condition('no', { content: '@@activate\nshown' }),
            { key: ['newest'] },
        ]);
        expect(contents).toEqual(['Entry 5', 'shown', 'Entry 7']);
        expect(requests).toHaveLength(0);
    });

    test('a dry run and entries without a condition send nothing', async ({ page }) => {
        const requests = await mockDecisionServer(page, answerByText);
        expect((await scan(page, [condition('YES'), { constant: true }], { dryRun: true })).contents).toEqual(['Entry 1']);
        expect((await scan(page, [{ key: ['newest'] }, { decisionMode: undefined, key: ['older'] }])).contents).toEqual(['Entry 0', 'Entry 1']);
        expect(requests).toHaveLength(0);
    });

    test('the state follows scan depth, extra sources and recursion', async ({ page }) => {
        const requests = await mockDecisionServer(page, (question, name, body) => ({ type: 'noul', noul: question.instructions.includes('lore') ? Number(Boolean(body.state.active_lore)) : 0.9 }));
        const { contents } = await scan(page, [
            condition('first', { scanDepth: 1 }),
            condition('needs the lore of the first'),
            condition('does not scan recursion, needs lore', { excludeRecursion: true }),
        ], { settings: { world_info_recursive: true } });
        expect(contents).toEqual(['Entry 0', 'Entry 1']);
        expect(requests.map(x => x.body.state)).toEqual(expect.arrayContaining([
            { messages: ['Alice: newest'] },
            { messages: ['Bob: older', 'Alice: newest'] },
            { messages: ['Bob: older', 'Alice: newest'], active_lore: ['Entry 0'] },
        ]));
        expect(requests).toHaveLength(3);
    });

    test('groups, probability and the likelihood needed work on the entries that are met', async ({ page }) => {
        await mockDecisionServer(page, question => ({ type: 'noul', noul: Number(question.instructions.match(/0\.\d+/)[0]) }));
        const entries = [
            condition('0.6', { group: 'g', groupOverride: true }),
            condition('0.9', { group: 'g' }),
            condition('0.9', { probability: 0 }),
            condition('0.8'),
        ];
        expect((await scan(page, entries)).contents).toEqual(['Entry 0', 'Entry 3']);
        const strict = await scan(page, entries, { decisions: { threshold: 0.75 } });
        expect(strict.contents).toEqual(['Entry 1', 'Entry 3']);
        expect(strict.report).toMatchObject({ met: 3, notMet: 1, activated: 2 });
    });

    test('without an answer the entry stays out, and is reported', async ({ page }) => {
        let sent = 0;
        await page.route('**/api/provider-request/send', route => {
            sent++;
            return route.fulfill({ status: 200, headers: { 'X-Provider-Status': '401' }, json: {} });
        });
        const entries = [condition('YES', { comment: 'Secret <b>door</b>' }), { key: ['newest'], ...condition('YES'), decisionMode: 'keywordOrDecision' }, { constant: true }];
        const result = await scan(page, entries);
        expect(result.contents).toEqual(['Entry 1', 'Entry 2']);
        expect(result.report).toMatchObject({ unresolved: 1, notMet: 0 });
        expect(sent).toBeGreaterThan(0);
        await expect(page.locator('#toast-container')).toContainText('Secret <b>door</b>');

        expect(await scan(page, entries, { decisions: { unresolved: 'stop' } })).toMatchObject({ contents: [], isAborted: true });
    });

    test('an unknown strategy does not activate', async ({ page }) => {
        const requests = await mockDecisionServer(page, answerByText);
        const { contents, report } = await scan(page, [{ key: ['newest'], decisionMode: 'futureMode', decisionCondition: 'YES' }]);
        expect(contents).toEqual([]);
        expect(report.entries[0].error.code).toBe('unknown_mode');
        expect(requests).toHaveLength(0);
    });

    test('looking further back for more entries stops at the most requests', async ({ page }) => {
        const requests = await mockDecisionServer(page, () => ({ type: 'noul', noul: 0.1 }));
        const { report } = await scan(page, [condition('never')], {
            chat: Array.from({ length: 30 }, (_, index) => `Message ${index}`),
            settings: { world_info_min_activations: 1 },
            decisions: { maxRequests: 5 },
        });
        expect(requests).toHaveLength(5);
        expect(report.error.code).toBe('request_limit');
    });

    test('a generation uses the conditions, and stopping it sends nothing to the writer', async ({ page }) => {
        const writer = await mockWriter(page, () => 'Reply');
        await mockDecisionServer(page, answerByText);
        const [avatar] = await createCharacters(page, [{ name: 'Guide', first_mes: 'Hello' }]);
        try {
            const prompts = await page.evaluate(async ({ avatar, entries }) => {
                const context = SillyTavern.getContext();
                const { newWorldInfoEntryTemplate } = await import('./scripts/world-info.js');
                const { getDecisionSettings } = await import('./scripts/extensions/decision-models/settings.js');
                await context.selectCharacterById(context.characters.findIndex(x => x.avatar === avatar));
                context.eventSource.on(context.eventTypes.WORLDINFO_ENTRIES_LOADED, ({ globalLore }) => {
                    globalLore.push(...entries.map((x, uid) => ({ ...structuredClone(newWorldInfoEntryTemplate), world: 'Book', uid, ...x })));
                });
                await context.generate('normal');
                const length = context.chat.length;
                getDecisionSettings().worldInfo.unresolved = 'stop';
                getDecisionSettings().worldInfo.profileId = 'deleted';
                await context.generate('normal');
                return { added: context.chat.length - length, isLocked: document.body.dataset.generating === 'true' };
            }, { avatar, entries: [condition('YES', { content: 'Lore of the tower' }), condition('no', { content: 'Lore of the cellar' })] });
            expect(writer).toHaveLength(1);
            expect(JSON.stringify(writer[0].messages)).toContain('Lore of the tower');
            expect(JSON.stringify(writer[0].messages)).not.toContain('Lore of the cellar');
            expect(prompts).toEqual({ added: 0, isLocked: false });
        } finally {
            await deleteTestData(page, [avatar]);
        }
    });
});

test.describe('World Info editor', () => {
    const BOOK = 'Decision test book';

    const deleteBook = page => page.evaluate(async name => {
        const { deleteWorldInfo } = await import('./scripts/world-info.js');
        await deleteWorldInfo(name);
    }, BOOK);

    test('strategy and condition are saved, and survive a character card', async ({ page }) => {
        // It stays if a run is interrupted
        await deleteBook(page);
        const requests = await mockDecisionServer(page, answerByText);
        await page.evaluate(async name => {
            const { createNewWorldInfo, createWorldInfoEntry, loadWorldInfo, saveWorldInfo, reloadEditor } = await import('./scripts/world-info.js');
            await createNewWorldInfo(name);
            const data = await loadWorldInfo(name);
            createWorldInfoEntry(name, data).content = 'Lore';
            await saveWorldInfo(name, data, true);
            document.querySelector('#WI-SP-button .drawer-toggle').dispatchEvent(new MouseEvent('click', { bubbles: true }));
            reloadEditor(name, true);
        }, BOOK);
        try {
            const entry = page.locator('#world_popup_entries_list .world_entry').first();
            await entry.locator('.inline-drawer-toggle').first().click();
            const block = entry.locator('.wi_decision_block');
            await expect(entry.locator('textarea[name="content"]')).toBeVisible();
            await expect(block).toBeHidden();
            await entry.locator('select[name="entryStateSelector"]').selectOption('decision');
            await expect(block).toBeVisible();
            await expect(block.locator('select')).toHaveValue('decision');
            await expect(block.locator('.wi_decision_output')).toHaveText('Without a condition, the decision model judges by the content.');
            // The settings tell what happens without a condition, and how
            const prompt = page.locator('#world_info_decision_fallback_prompt');
            await page.locator('#world_info_decision_fallback').selectOption('none', { force: true });
            await expect(block.locator('.wi_decision_output')).toHaveText('Without a condition, this entry does not activate.');
            await expect(page.locator('#world_info_decision_fallback_prompt_block')).toHaveCSS('display', 'none');
            await page.locator('#world_info_decision_fallback').selectOption('keywords', { force: true });
            await prompt.evaluate(x => { x.value = 'Mine: {{entry}}'; x.dispatchEvent(new Event('change')); });
            expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.decisionModels.worldInfo)).toMatchObject({ fallback: 'keywords', fallbackPrompt: 'Mine: {{entry}}' });
            await page.locator('#world_info_decision_fallback_restore').evaluate(x => x.click());
            await expect(prompt).toHaveValue(/Judge keywords by their meaning/);
            expect(await page.evaluate(() => SillyTavern.getContext().extensionSettings.decisionModels.worldInfo.fallbackPrompt)).toBe('');
            await block.locator('select').selectOption('keywordAndDecision');
            await block.locator('textarea').fill('YES, the party is inside');
            await expect(block.locator('.wi_decision_output')).toHaveText('Without keywords, this entry does not activate.');

            await block.locator('.wi_decision_test').click();
            await expect(block.locator('.wi_decision_output')).toContainText(/Condition (not )?met|Check failed/);
            expect(requests.length).toBeLessThanOrEqual(1);

            const read = () => page.evaluate(async name => {
                const { loadWorldInfo, convertCharacterBook } = await import('./scripts/world-info.js');
                const { entries } = await loadWorldInfo(name);
                const { decisionMode, decisionCondition } = Object.values(entries)[0];
                const book = convertCharacterBook({ entries: [{ keys: [], content: '', enabled: true, extensions: { decision_mode: decisionMode, decision_condition: decisionCondition } }, { keys: [], content: '', enabled: true, extensions: {} }] });
                return { decisionMode, decisionCondition, card: Object.values(book.entries).map(x => [x.decisionMode, x.decisionCondition]) };
            }, BOOK);
            const saved = { decisionMode: 'keywordAndDecision', decisionCondition: 'YES, the party is inside' };
            await expect.poll(read).toEqual({ ...saved, card: [Object.values(saved), ['off', '']] });

            // The server writes the book into the card.
            const card = await page.evaluate(async world => {
                const { getRequestHeaders } = await import('./script.js');
                const { loadWorldInfo, saveWorldInfo } = await import('./scripts/world-info.js');
                // The editor saves a moment later
                await saveWorldInfo(world, await loadWorldInfo(world), true);
                const form = new FormData();
                form.append('ch_name', 'Card with a book');
                form.append('world', world);
                const avatar_url = await (await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form })).text();
                const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
                const exported = await (await post('/api/characters/export', { format: 'json', avatar_url })).json();
                await post('/api/characters/delete', { avatar_url, delete_chats: true });
                return exported.data.character_book.entries[0].extensions;
            }, BOOK);
            expect(card).toMatchObject({ decision_mode: saved.decisionMode, decision_condition: saved.decisionCondition });

            // Another strategy switches the check off, and keeps the text.
            await entry.locator('select[name="entryStateSelector"]').selectOption('normal');
            await expect(block).toBeHidden();
            await expect.poll(async () => (await read()).decisionMode).toBe('off');
            expect((await read()).decisionCondition).toBe(saved.decisionCondition);
        } finally {
            await deleteBook(page);
        }
    });
});
