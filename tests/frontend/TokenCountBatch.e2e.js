import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';
import { TOKEN_COUNT_BATCH_SIZE } from '../../public/scripts/constants.js';

async function prepareHistory(page, contents, model = 'gpt-4o', context = 16000) {
    return await page.evaluate(async ({ contents, model, context }) => {
        const { prepareOpenAIMessages, oai_settings, promptManager } = await import('./scripts/openai.js');
        Object.assign(oai_settings, {
            chat_completion_source: 'openai',
            openai_model: model,
            openai_max_context: context,
            openai_max_tokens: 256,
            names_behavior: 1,
            squash_system_messages: false,
        });
        const messages = contents.map(content => ({ role: 'user', content, name: 'Test User' }));
        const [chat] = await prepareOpenAIMessages({
            type: 'normal', messages, messageExamples: [], extensionPrompts: {},
            name2: 'Alice', worldInfoBefore: '', worldInfoAfter: '', charDescription: '', scenario: '',
        }, false);
        const history = chat.filter(m => m.content?.startsWith('Probe'));
        return { history, usage: promptManager.tokenUsage };
    }, { contents, model, context });
}

test.describe('Chat Completion history token counting', () => {
    test.beforeEach(testSetup.awaitST);

    test('batches only uncached messages and keeps names, duplicates and order', async ({ page }) => {
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (body[0]?.content?.startsWith('Probe')) requests.push(body);
            await route.continue();
        });
        const contents = Array.from({ length: TOKEN_COUNT_BATCH_SIZE + 3 }, (_, i) => 'Probe ' + i);
        contents[1] = contents[0];
        const first = await prepareHistory(page, contents);
        expect(first.history.map(m => m.content)).toEqual([...contents].reverse());
        expect(requests.map(r => r.length)).toEqual([TOKEN_COUNT_BATCH_SIZE - 1, 3]);
        expect(requests.flat().every(m => m.name === 'Test_User')).toBe(true);
        expect(first.history.every(m => m.name === 'Test_User')).toBe(true);
        requests.length = 0;
        expect(await prepareHistory(page, contents)).toEqual(first);
        expect(requests).toHaveLength(0);
        await prepareHistory(page, contents, 'gpt-4');
        expect(requests).toHaveLength(2);
    });

    test('slides four history batches and consumes out-of-order counts in history order', async ({ page }) => {
        const contents = Array.from({ length: 6 * TOKEN_COUNT_BATCH_SIZE }, (_, i) => 'Probe window ' + i);
        const gates = Array.from({ length: 6 }, () => Promise.withResolvers());
        const batches = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Probe window ')) return route.continue();
            const batch = contents.indexOf(body[0].content) / TOKEN_COUNT_BATCH_SIZE;
            batches.push(batch);
            await gates[batch].promise;
            await route.continue();
        });

        const result = prepareHistory(page, contents);
        let first;
        try {
            await expect.poll(() => [...batches].sort()).toEqual([0, 1, 2, 3]);
            const last = page.waitForResponse(r => r.url().includes('/api/tokenizers/openai/count?')
                && r.request().postDataJSON()[0]?.content === contents[3 * TOKEN_COUNT_BATCH_SIZE]);
            gates[3].resolve();
            await (await last).finished();
            gates[0].resolve();
            // The second and third batches are still pending. The next window must not wait for all four.
            await expect.poll(() => [...batches].sort()).toEqual([0, 1, 2, 3, 4]);
        } finally {
            for (const gate of gates) gate.resolve();
            first = await result;
        }
        expect(first.history.map(m => m.content)).toEqual([...contents].reverse());
        expect(await prepareHistory(page, contents)).toEqual(first);
        expect(batches.sort()).toEqual([0, 1, 2, 3, 4, 5]);
    });

    test('a late preview keeps its own counts without replacing a newer send', async ({ page }) => {
        const held = Promise.withResolvers();
        const release = Promise.withResolvers();
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            if (route.request().postDataJSON()[0]?.content === 'Probe preview') {
                held.resolve();
                await release.promise;
            }
            await route.continue();
        });

        const live = ['Probe live', 'Probe live reply'];
        const expected = await prepareHistory(page, live);
        const preview = page.evaluate(async () => {
            const { prepareOpenAIMessages } = await import('./scripts/openai.js');
            const [chat, counts] = await prepareOpenAIMessages({
                type: 'normal', messages: [{ role: 'user', content: 'Probe preview' }],
                messageExamples: [], extensionPrompts: {}, name2: 'Alice',
                worldInfoBefore: '', worldInfoAfter: '', charDescription: '', scenario: '',
            }, true);
            return { messages: chat.filter(m => m.content?.startsWith('Probe')), tokens: counts.chatHistory };
        });
        const readState = () => page.evaluate(async () => {
            const { openai_messages_count, promptManager } = await import('./scripts/openai.js');
            return {
                messages: openai_messages_count,
                counts: promptManager.tokenHandler.getCounts(),
                total: promptManager.tokenHandler.getTotal(),
                usage: promptManager.tokenUsage,
            };
        });

        let sent;
        try {
            await Promise.race([held.promise, preview.then(() => { throw new Error('Preview was not held'); })]);
            expect(await prepareHistory(page, live)).toEqual(expected);
            sent = await readState();
        } finally {
            release.resolve();
        }
        const result = await preview;
        expect(result.messages.map(m => m.content)).toEqual(['Probe preview']);
        expect(result.tokens).toBeGreaterThan(0);
        expect(result.tokens).toBeLessThan(sent.counts.chatHistory);
        expect(sent.total).toBe(sent.usage);
        expect(sent.counts).not.toHaveProperty('undefined');
        expect(await readState()).toEqual(sent);
    });

    test('shares four batch slots and releases a failed one while the others are pending', async ({ page }) => {
        const gates = Array.from({ length: 5 }, () => Promise.withResolvers());
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Slot ')) return route.continue();
            const ids = body.map(m => Number(m.content.slice(5)));
            const slot = Math.floor(ids[0] / 2);
            requests.push(ids);
            await gates[slot].promise;
            if (slot === 3 && body.length > 1) return route.fulfill({ status: 503 });
            const counts = ids.map(id => 10 + id);
            const data = counts.length === 1 ? { token_count: counts[0] } : { token_counts: counts };
            await route.fulfill({ json: { ...data, estimated: false } });
        });

        const initial = await page.evaluate(async () => {
            const { prefetchOpenAITokenCounts, countTokensOpenAIAsync } = await import('./scripts/tokenizers.js');
            const { oai_settings } = await import('./scripts/openai.js');
            Object.assign(oai_settings, { chat_completion_source: 'openai', openai_model: 'gpt-4o' });
            const rows = Array.from({ length: 10 }, (_, i) => ({ role: 'user', content: 'Slot ' + i }));
            let started = 0;
            const onSend = (_, xhr, settings) => {
                if (typeof settings.data === 'string' && settings.data.includes('Slot ')) started++;
            };
            jQuery(document).on('ajaxSend', onSend);
            // Verify all synchronous starts before any HTTP response can free a slot.
            const start = i => prefetchOpenAITokenCounts(rows.slice(i, i + 2));
            const pending = Promise.all([0, 2, 4, 6, 8, 8].map(start));
            jQuery(document).off('ajaxSend', onSend);
            const read = () => Promise.all(rows.map(row => countTokensOpenAIAsync(row, true)));
            window.slotCounts = pending.then(async () => [await read(), await read()]);
            return started;
        });
        try {
            expect(initial).toBe(4);
            await expect.poll(() => requests.length).toBe(4);
            gates[3].resolve();
            await expect.poll(() => requests.length).toBe(5);
            expect(requests[4]).toEqual([8, 9]);
        } finally {
            for (const gate of gates) gate.resolve();
        }
        const counts = Array.from({ length: 10 }, (_, i) => 10 + i);
        expect(await page.evaluate(() => window.slotCounts)).toEqual([counts, counts]);
        expect(requests.sort((a, b) => a[0] - b[0] || a.length - b.length))
            .toEqual([[0, 1], [2, 3], [4, 5], [6], [6, 7], [7], [8, 9]]);
    });

    test('keeps the same one-token cutoff across concurrent history batches', async ({ page }) => {
        const size = 2 * TOKEN_COUNT_BATCH_SIZE + 2;
        const contents = prefix => Array.from({ length: size + TOKEN_COUNT_BATCH_SIZE }, (_, i) => 'Probe ' + prefix + i);
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Probe ')) return route.continue();
            const counts = body.map(() => 202);
            const data = counts.length === 1 ? { token_count: counts[0] } : { token_counts: counts };
            await route.fulfill({ json: { ...data, estimated: false } });
        });

        const reference = await prepareHistory(page, contents('base').slice(0, size));
        expect(reference.history).toHaveLength(size);
        const exact = reference.usage + 256 + 3;
        const full = await prepareHistory(page, contents('full'), 'gpt-4o', exact);
        const short = await prepareHistory(page, contents('less'), 'gpt-4o', exact - 1);
        expect(full.usage).toBe(reference.usage);
        expect(full.history.map(m => m.content)).toEqual(contents('full').slice(0, size).reverse());
        expect(short.history.map(m => m.content)).toEqual(contents('less').slice(0, size - 1).reverse());
        expect(await prepareHistory(page, contents('full'), 'gpt-4o', exact - 1)).toEqual({
            usage: short.usage,
            history: full.history.slice(1),
        });
    });

    test('does not prefetch past a cached cutoff and batches older messages when the budget grows', async ({ page }) => {
        const recent = Array.from({ length: TOKEN_COUNT_BATCH_SIZE }, (_, i) => 'Probe recent ' + i);
        const older = Array.from({ length: TOKEN_COUNT_BATCH_SIZE }, (_, i) => 'Probe older ' + i);
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Probe ')) return route.continue();
            requests.push(body.map(m => m.content));
            const counts = body.map(() => 202);
            const data = counts.length === 1 ? { token_count: counts[0] } : { token_counts: counts };
            await route.fulfill({ json: { ...data, estimated: false } });
        });

        const warm = await prepareHistory(page, recent);
        expect(warm.history).toHaveLength(recent.length);
        const contents = [...recent, ...older];
        const short = await prepareHistory(page, contents, 'gpt-4o', warm.usage + 256 + 3 - 1);
        expect(short.history).toEqual(warm.history.slice(1));
        expect(requests).toEqual([recent]);

        const expanded = await prepareHistory(page, contents);
        expect(expanded.history.map(m => m.content)).toEqual([...contents].reverse());
        expect(requests).toEqual([recent, older]);
    });

    test('restarts batching after a single miss followed by a long cached prefix', async ({ page }) => {
        const recent = Array.from({ length: 6 * TOKEN_COUNT_BATCH_SIZE - 1 }, (_, i) => 'Probe warm ' + i);
        const older = Array.from({ length: 2 * TOKEN_COUNT_BATCH_SIZE }, (_, i) => 'Probe old ' + i);
        await prepareHistory(page, recent);
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (body[0]?.content?.startsWith('Probe ')) requests.push(body.map(m => m.content));
            await route.continue();
        });

        const contents = ['Probe new', ...recent, ...older];
        const full = await prepareHistory(page, contents);
        expect(full.history.map(m => m.content)).toEqual([...contents].reverse());
        expect(requests[0]).toEqual(['Probe new']);
        expect(requests.slice(1).sort((a, b) => older.indexOf(a[0]) - older.indexOf(b[0]))).toEqual([
            older.slice(0, TOKEN_COUNT_BATCH_SIZE), older.slice(TOKEN_COUNT_BATCH_SIZE),
        ]);
        requests.length = 0;
        expect(await prepareHistory(page, contents)).toEqual(full);
        expect(requests).toHaveLength(0);
    });

    test('keeps a message that exactly fits and stops when one token short', async ({ page }) => {
        const contents = ['Probe first', 'Probe second', 'Probe third'];
        const first = await prepareHistory(page, contents);
        const exact = first.usage + 256 + 3;
        expect(first.history).toHaveLength(3);
        expect(await prepareHistory(page, contents, 'gpt-4o', exact)).toEqual(first);
        const short = await prepareHistory(page, contents, 'gpt-4o', exact - 1);
        expect(short.history).toEqual(first.history.slice(1));
    });

    test('counts arrays once per unique text and applies the caller padding once', async ({ page }) => {
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Array ')) return route.continue();
            requests.push(body.length);
            await route.fulfill({ json: { token_counts: [13, 17], estimated: false } });
        });
        const totals = await page.evaluate(async () => {
            const { countTokensOpenAIAsync } = await import('./scripts/tokenizers.js');
            const { oai_settings } = await import('./scripts/openai.js');
            oai_settings.chat_completion_source = 'openai';
            const messages = ['A', 'B', 'A'].map(text => ({ role: 'user', content: 'Array ' + text }));
            oai_settings.openai_model = 'gpt-4o';
            const normal = await countTokensOpenAIAsync(messages);
            const full = await countTokensOpenAIAsync(messages, true);
            oai_settings.openai_model = 'claude';
            const claude = await countTokensOpenAIAsync(messages);
            return { normal, full, claude };
        });
        expect(totals).toEqual({ normal: 41, full: 43, claude: 43 });
        expect(requests).toEqual([2, 2]);
    });

    test('shares counts across overlapping preview batches and individual messages', async ({ page }) => {
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Overlap ')) return route.continue();
            const ids = body.map(m => Number(m.content.slice(8)));
            requests.push(ids);
            const json = body.length > 1 ? { token_counts: ids } : { token_count: ids[0] };
            await route.fulfill({ json: { ...json, estimated: false } });
        });
        const counts = await page.evaluate(async () => {
            const { countTokensOpenAIAsync, prefetchOpenAITokenCounts } = await import('./scripts/tokenizers.js');
            const [a, b, c, d, e, f] = [11, 13, 17, 19, 23, 29].map(n => ({ role: 'user', content: 'Overlap ' + n }));
            // Start in the same turn, before any of the responses can populate the cache.
            const preview = prefetchOpenAITokenCounts([a, b, c]);
            const single = countTokensOpenAIAsync(d, true);
            const send = countTokensOpenAIAsync([e, d, c, b, c, f], true);
            const other = countTokensOpenAIAsync(a);
            await preview;
            return Promise.all([single, send, other]);
        });
        expect(counts).toEqual([19, 118, 9]);
        expect(requests).toHaveLength(3);
        expect(requests).toContainEqual([23, 29]);
        expect(requests.flat().sort((a, b) => a - b)).toEqual([11, 13, 17, 19, 23, 29]);
    });

    test('keeps full history batches when a send is one message ahead of a preview', async ({ page }) => {
        const recent = ['Probe send', 'Probe reply', 'Probe earlier'];
        await prepareHistory(page, recent);
        const older = Array.from({ length: 3 * TOKEN_COUNT_BATCH_SIZE }, (_, i) => 'Probe old ' + i);
        const sizes = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (body[0]?.content?.startsWith('Probe old ')) sizes.push(body.length);
            await route.continue();
        });

        const history = await page.evaluate(async ({ recent, older }) => {
            const { prepareOpenAIMessages } = await import('./scripts/openai.js');
            const prepare = async (contents) => {
                const messages = contents.map(content => ({ role: 'user', content, name: 'Test User' }));
                const [chat] = await prepareOpenAIMessages({
                    type: 'normal', messages, messageExamples: [], extensionPrompts: {},
                    name2: 'Alice', worldInfoBefore: '', worldInfoAfter: '', charDescription: '', scenario: '',
                }, false);
                return chat.filter(m => m.content?.startsWith('Probe')).map(m => m.content);
            };
            return Promise.all([prepare([...recent.slice(1), ...older]), prepare([...recent, ...older])]);
        }, { recent, older });

        expect(history[0]).toEqual([...recent.slice(1), ...older].reverse());
        expect(history[1]).toEqual([...recent, ...older].reverse());
        expect(sizes).toEqual([TOKEN_COUNT_BATCH_SIZE - 2, TOKEN_COUNT_BATCH_SIZE, TOKEN_COUNT_BATCH_SIZE, 2]);
    });

    test('releases failed prefetches and retries estimated single counts', async ({ page }) => {
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Recover ')) return route.continue();
            requests.push(body.length);
            if (body.length > 1) return route.fulfill({ status: 503 });
            const estimated = requests.length === 2;
            await route.fulfill({ json: { token_count: estimated ? 52 : 137, estimated } });
        });
        const counts = await page.evaluate(async () => {
            const { countTokensOpenAIAsync, prefetchOpenAITokenCounts } = await import('./scripts/tokenizers.js');
            const messages = ['A', 'B'].map(text => ({ role: 'user', content: 'Recover ' + text }));
            const count = () => countTokensOpenAIAsync(messages[0], true);
            const preview = prefetchOpenAITokenCounts(messages);
            const first = await Promise.all([count(), count()]);
            await preview;
            return [...first, await count(), await count()];
        });
        expect(counts).toEqual([52, 52, 137, 137]);
        expect(requests).toEqual([2, 1, 1]);
    });

    test('keeps concurrent models separate and releases rejected single counts', async ({ page }) => {
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            if (route.request().postDataJSON()[0]?.content !== 'Concurrent models') return route.continue();
            const model = new URL(route.request().url()).searchParams.get('model');
            const first = !requests.includes(model);
            requests.push(model);
            if (model === 'gpt-4' && first) return route.fulfill({ status: 503 });
            await route.fulfill({ json: { token_count: model === 'gpt-4' ? 21 : 34, estimated: false } });
        });
        const results = await page.evaluate(async () => {
            const { countTokensOpenAIAsync } = await import('./scripts/tokenizers.js');
            const { oai_settings } = await import('./scripts/openai.js');
            const count = (model) => {
                Object.assign(oai_settings, { chat_completion_source: 'openai', openai_model: model });
                return countTokensOpenAIAsync({ role: 'user', content: 'Concurrent models' }, true);
            };
            const first = await Promise.allSettled([count('gpt-4'), count('gpt-4'), count('gpt-4o')]);
            return [first.map(r => r.status === 'fulfilled' ? r.value : r.status), await count('gpt-4'), await count('gpt-4o')];
        });
        expect(results).toEqual([['rejected', 'rejected', 34], 21, 34]);
        expect(requests.sort()).toEqual(['gpt-4', 'gpt-4', 'gpt-4o']);
    });

    test('retries the original message when its caller edits it during a batch', async ({ page }) => {
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Edit ')) return route.continue();
            if (body.length > 1) return route.fulfill({ status: 503 });
            requests.push(body[0].content);
            const count = body[0].content === 'Edit before' ? 11 : 22;
            await route.fulfill({ json: { token_count: count, estimated: false } });
        });
        const results = await page.evaluate(async () => {
            const { countTokensOpenAIAsync, prefetchOpenAITokenCounts } = await import('./scripts/tokenizers.js');
            const original = { role: 'user', content: 'Edit before' };
            const mutable = { ...original };
            const preview = prefetchOpenAITokenCounts([original, { role: 'assistant', content: 'Edit other' }]);
            const waiting = countTokensOpenAIAsync(mutable, true);
            mutable.content = 'Edit after';
            await preview;
            return [await waiting, await countTokensOpenAIAsync(original, true), await countTokensOpenAIAsync(mutable, true)];
        });
        expect(results).toEqual([11, 11, 22]);
        expect(requests).toEqual(['Edit before', 'Edit after']);
    });

    for (const sync of [false, true]) {
        test('keeps estimates out of the ' + (sync ? 'sync' : 'async') + ' cache across reloads', async ({ page }) => {
            const message = { role: 'user', content: 'Retry count' };
            const model = 'gemma';
            const requests = [];
            await page.route('**/api/tokenizers/openai/count?*', async route => {
                const body = route.request().postDataJSON();
                if (body[0]?.content !== message.content) return route.continue();
                requests.push(body);
                const json = requests.length === 1 ? { token_count: 52, estimated: true } : { token_count: 137, estimated: false };
                await route.fulfill({ json });
            });
            const count = () => page.evaluate(async ({ message, model, sync }) => {
                const { countTokensOpenAI, countTokensOpenAIAsync, saveTokenCache } = await import('./scripts/tokenizers.js');
                const { oai_settings } = await import('./scripts/openai.js');
                Object.assign(oai_settings, { chat_completion_source: 'openai', openai_model: model });
                const value = sync ? countTokensOpenAI(message, true) : await countTokensOpenAIAsync(message, true);
                await saveTokenCache();
                return value;
            }, { message, model, sync });

            expect(await count()).toBe(52);
            await testSetup.awaitST({ page });
            expect(await count()).toBe(137);
            expect(await count()).toBe(137);
            expect(requests).toHaveLength(2);
        });
    }

    test('uses fallback tokenizer counts only for the current generation', async ({ page }) => {
        const sizes = [];
        let fallback = true;
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Fallback ')) return route.continue();
            sizes.push(body.length);
            const counts = body.map(() => fallback ? 12 : 30);
            const result = body.length > 1 ? { token_counts: counts } : { token_count: counts[0] };
            await route.fulfill({ json: { ...result, estimated: fallback, fallback } });
        });

        const count = (start = false) => page.evaluate(async start => {
            const { countTokensOpenAIAsync, saveTokenCache } = await import('./scripts/tokenizers.js');
            const { oai_settings } = await import('./scripts/openai.js');
            const { eventSource, event_types } = await import('./script.js');
            Object.assign(oai_settings, { chat_completion_source: 'openai', openai_model: 'qwen2' });
            if (start) await eventSource.emit(event_types.GENERATION_STARTED, 'normal', {}, true);
            const messages = ['A', 'B'].map(content => ({ role: 'user', content: 'Fallback ' + content }));
            const single = { role: 'user', content: 'Fallback single' };
            const result = await countTokensOpenAIAsync(messages, true);
            const one = await countTokensOpenAIAsync(single, true);
            await saveTokenCache();
            return [result, one];
        }, start);

        expect(await count()).toEqual([24, 12]);
        expect(await count()).toEqual([24, 12]);
        expect(sizes).toEqual([2, 1]);
        await testSetup.awaitST({ page });
        expect(await count()).toEqual([24, 12]);
        expect(sizes).toEqual([2, 1, 2, 1]);
        fallback = false;
        expect(await count(true)).toEqual([60, 30]);
        await testSetup.awaitST({ page });
        expect(await count()).toEqual([60, 30]);
        expect(sizes).toEqual([2, 1, 2, 1, 2, 1]);
    });

    test('uses unmarked counts from older servers without persisting them', async ({ page }) => {
        const requests = [];
        await page.route('**/api/tokenizers/openai/count?*', async route => {
            const body = route.request().postDataJSON();
            if (!body[0]?.content?.startsWith('Unmarked')) return route.continue();
            requests.push(body.length);
            if (body.length > 1) return route.fulfill({ json: { token_counts: [52, 52] } });
            return route.fulfill({ json: { token_count: 137 } });
        });
        const totals = await page.evaluate(async () => {
            const { countTokensOpenAIAsync } = await import('./scripts/tokenizers.js');
            const messages = ['A', 'B'].map(text => ({ role: 'user', content: 'Unmarked ' + text }));
            return [await countTokensOpenAIAsync(messages, true), await countTokensOpenAIAsync(messages[0], true)];
        });
        expect(totals).toEqual([274, 137]);
        expect(requests).toEqual([2, 1, 1, 1]);
    });

    test('ignores counts saved before estimates could be identified', async ({ page }) => {
        const message = { role: 'user', content: 'Legacy count' };
        await page.evaluate(async message => {
            const { localforage } = await import('./lib.js');
            const { getStringHash } = await import('./scripts/utils.js');
            const store = localforage.createInstance({ name: 'SillyTavern_ChatCompletions' });
            const key = 'gemma-' + getStringHash(JSON.stringify(message));
            await store.setItem('tokenCache', { undefined: { [key]: 100000, [key + '-v2']: 100000 } });
        }, message);
        await testSetup.awaitST({ page });
        const count = await page.evaluate(async message => {
            const { countTokensOpenAIAsync } = await import('./scripts/tokenizers.js');
            const { oai_settings } = await import('./scripts/openai.js');
            Object.assign(oai_settings, { chat_completion_source: 'openai', openai_model: 'gemma' });
            return countTokensOpenAIAsync(message, true);
        }, message);
        expect(count).toBeGreaterThan(0);
        expect(count).toBeLessThan(100000);
    });

    const failures = ['incomplete', 'invalid', 'unavailable', 'estimated', 'legacy'];
    for (const failure of failures) {
        const expected = failure === 'legacy' ? [1, 1, 1] : [3, 1, 1, 1];
        test('falls back to single counts on ' + failure + ' batch responses', async ({ page }) => {
            const requests = [];
            await page.route('**/api/tokenizers/openai/count?*', async route => {
                const body = route.request().postDataJSON();
                if (!body[0]?.content?.startsWith('Probe')) return route.continue();
                requests.push(body.length);
                if (body.length === 1) return route.continue();
                if (failure === 'legacy') return route.fulfill({ json: { token_count: 100000 } });
                if (failure === 'estimated') return route.fulfill({ json: { token_counts: [100000, 1, 1], estimated: true } });
                if (failure === 'unavailable') return route.fulfill({ status: 503 });
                const counts = failure === 'invalid' ? [100000, -1, 42] : [100000];
                await route.fulfill({ json: { token_counts: counts, estimated: false } });
            });
            const first = await prepareHistory(page, ['Probe A', 'Probe B', 'Probe C']);
            expect(first.history).toHaveLength(3);
            expect(requests).toEqual([3, 1, 1, 1]);
            requests.length = 0;
            const next = await prepareHistory(page, ['Probe D', 'Probe E', 'Probe F']);
            expect(next.history).toHaveLength(3);
            expect(requests).toEqual(expected);
        });
    }
});
