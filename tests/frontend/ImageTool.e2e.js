import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Image generation', () => {
    test.beforeEach(testSetup.goST);

    test.beforeEach(async ({ page }) => {
        await page.waitForFunction(() => document.querySelector('dialog[open] .onboarding')
            || window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
        const welcome = page.locator('dialog[open]').filter({ has: page.locator('.onboarding') });
        if (await welcome.count()) {
            await welcome.getByRole('textbox').fill('Image test user');
            await welcome.locator('.popup-button-ok').click();
        }
        await page.waitForFunction(() => window.SillyTavern?.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    });

    test('tells the model when no image was generated', async ({ page }) => {
        await page.route('**/api/sd/sdcpp/generate', route => route.fulfill({ status: 500, body: 'Out of memory' }));
        const result = await page.evaluate(async () => {
            const { extensionSettings, ToolManager } = window.SillyTavern.getContext();
            Object.assign(extensionSettings.sd, { source: 'sdcpp', sdcpp_url: 'http://localhost:1234' });
            $('#sd_function_tool').prop('checked', true).trigger('input');
            const result = await ToolManager.invokeFunctionTool('GenerateImage', { prompt: 'A harbour at night' });
            return { isError: result instanceof Error, text: String(result) };
        });
        expect(result).toEqual({ isError: true, text: expect.stringContaining('No image was generated') });
    });

    test('overlapping image commands isolate their settings and preserve edits', async ({ page }) => {
        const payloads = [];
        await page.route('**/api/sd/sdcpp/generate', async route => {
            const { seed, width, height, steps } = route.request().postDataJSON();
            payloads.push([seed, width, height, steps]);
            await route.fulfill({ status: 503, body: 'Busy' });
        });

        const settings = await page.evaluate(async () => {
            const ctx = window.SillyTavern.getContext();
            const sd = ctx.extensionSettings.sd;
            Object.assign(sd, { source: 'sdcpp', sdcpp_url: 'http://localhost:1234', seed: -1, width: 512, height: 512, steps: 20, free_extend: false, refine_mode: false });
            const started = Promise.withResolvers();
            const wait = Promise.withResolvers();
            const hold = async () => {
                ctx.eventSource.removeListener(ctx.eventTypes.SD_PROMPT_PROCESSING, hold);
                started.resolve(undefined);
                await wait.promise;
            };
            ctx.eventSource.on(ctx.eventTypes.SD_PROMPT_PROCESSING, hold);
            const pending = ctx.executeSlashCommandsWithOptions('/imagine quiet=true seed=11 width=640 height=768 steps=12 first');
            await started.promise;
            await ctx.executeSlashCommandsWithOptions('/imagine quiet=true seed=22 width=896 height=960 steps=24 second');
            sd.seed = 77;
            wait.resolve(undefined);
            await pending;
            return [sd.seed, sd.width, sd.height, sd.steps];
        });
        expect(payloads).toEqual([[22, 896, 960, 24], [11, 640, 768, 12]]);
        expect(settings).toEqual([77, 512, 512, 20]);
    });

    test('stopping an active image discards it but keeps its group until the backend responds', async ({ page }) => {
        const uploads = [];
        const started = Promise.withResolvers();
        const finish = Promise.withResolvers();
        await page.route('**/api/images/upload', async route => {
            uploads.push(route.request().url());
            await route.fulfill({ json: { path: '/unexpected.png' } });
        });
        await page.route('**/api/sd/sdcpp/generate', async route => {
            started.resolve(undefined);
            await finish.promise;
            await route.fulfill({ json: { images: ['aGVsbG8='] } });
        });

        const stop = await page.evaluateHandle(async () => {
            const ctx = window.SillyTavern.getContext();
            const { SlashCommandAbortController } = await import(new URL('/scripts/slash-commands/SlashCommandAbortController.js', location.href).href);
            const controller = new SlashCommandAbortController();
            Object.assign(ctx.extensionSettings.sd, { source: 'sdcpp', sdcpp_url: 'http://localhost:1234', generation_groups: { sdcpp: 'A' }, free_extend: false, refine_mode: false });
            const image = ctx.executeSlashCommandsWithOptions('/imagine quiet=true test', { abortController: controller });
            return async () => {
                controller.abort('Cancel', true);
                await image;
            };
        });
        await started.promise;
        const state = await page.evaluateHandle(async cancel => {
            const { acquireGenerationGroup } = await import(new URL('/scripts/util/generation-groups.js', location.href).href);
            let acquired = false;
            const next = acquireGenerationGroup('A').then(release => {
                acquired = true;
                return release();
            });
            await cancel();
            return { acquired, next };
        }, stop);
        finish.resolve(undefined);
        await state.evaluate(result => result.next);
        expect(await state.evaluate(result => result.acquired)).toBe(false);
        expect(uploads).toEqual([]);
    });
});
