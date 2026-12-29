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
            await route.fulfill({ json: { token_counts: [13, 17] } });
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

    const failures = ['incomplete', 'invalid', 'unavailable', 'legacy'];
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
                if (failure === 'unavailable') return route.fulfill({ status: 503 });
                const counts = failure === 'invalid' ? [100000, -1, 42] : [100000];
                await route.fulfill({ json: { token_counts: counts } });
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
