import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

/** The live setup reads and changes the existing controls of every API, and nothing else. */

test.describe.configure({ mode: 'default', timeout: 60000 });

/** @type {import('@playwright/test').Page} All tests share one page, because the app takes long to load */
let page;

test.beforeAll(async ({ browser }) => {
    test.setTimeout(120000);
    page = await browser.newPage();
    await page.route('**/api/backends/**', route => route.fulfill({ json: { data: [] } }));
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
    // A fresh account would wait behind the welcome dialog, with the app only partly started
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify({ ...JSON.parse(data.settings), firstRun: false }) } });
    });
    await testSetup.awaitST({ page });
});

test.afterAll(() => page.close());

for (const [api, mode, keys] of [
    ['openai', 'cc', ['response-length', 'streaming', 'temperature', 'top-p']],
    ['textgenerationwebui', 'tc', ['response-length', 'streaming', 'temperature', 'top-p']],
    ['novel', 'tc', ['response-length', 'temperature', 'top-p']],
    ['kobold', 'tc', ['response-length', 'temperature', 'top-p']],
]) {
    test(`${api}: values are read, changed and described`, async () => {
        const result = await page.evaluate(async (api) => {
            const { readLiveSetup, setGenerationValue, describeGenerationControl, getManualChanges } = await import('./scripts/extensions/connection-manager/manager/live.js');
            $('#main_api').val(api).trigger('change');
            await new Promise(resolve => setTimeout(resolve, 300));
            const warnings = [];
            const warn = console.warn;
            console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
            const before = await readLiveSetup();
            setGenerationValue('temperature', 0.7);
            setGenerationValue('response-length', 222);
            setGenerationValue('top-p', 0.6);
            const after = await readLiveSetup();
            console.warn = warn;
            return {
                before, after, warnings: warnings.filter(x => x.includes('Could not read')),
                types: ['temperature', 'response-length', 'top-p'].map(key => describeGenerationControl(key)?.type),
                changed: getManualChanges(undefined, after).map(x => x.key),
            };
        }, api);

        expect(result.warnings).toEqual([]);
        expect(result.after).toMatchObject({ mode, mainApi: api, values: { temperature: 0.7, 'response-length': 222, 'top-p': 0.6 } });
        expect(Object.keys(result.after.values)).toEqual(expect.arrayContaining(keys));
        expect(result.types).toEqual(['number', 'number', 'number']);
        // Only what the preset saves can differ from it
        expect(Object.keys(result.after.presetValues)).toEqual(expect.arrayContaining(result.changed));
        // Nothing but the changed settings is different
        const { temperature: t1, 'response-length': r1, 'top-p': p1, ...restBefore } = result.before.values;
        const { temperature: t2, 'response-length': r2, 'top-p': p2, ...restAfter } = result.after.values;
        expect([t1, t2, r1, r2, p1, p2].every(Number.isFinite)).toBe(true);
        expect(restAfter).toEqual(restBefore);
    });
}
