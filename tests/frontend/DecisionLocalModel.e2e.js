import { test, expect } from '@playwright/test';
import { run, setupDecisions } from './decision-test-utils.js';

const GB = 1e9;

/**
 * Stands in for the routes of the local model. The download advances with each status request.
 * @param {import('@playwright/test').Page} page Page
 * @param {object} [status] Other values of the status
 * @returns {Promise<{status: any, asked: any[], calls: string[]}>} State of the stand-in
 */
async function mockLocalModel(page, status = {}) {
    const server = {
        status: { model: 'kev-0.8b', supported: true, installed: false, running: false, hasGpu: false, gpuFailed: false, downloadSize: 840e6, diskSize: 0, memory: 32 * GB, lowMemory: false, progress: null, error: null, canManage: true, ...status },
        asked: [],
        /** @type {boolean[]} */
        useGpu: [],
        calls: [],
        isPaused: false,
        /** @type {Promise<any>|null} Ends when the model is loaded */
        load: null,
    };
    await page.route('**/api/local-decisions/*', async route => {
        const name = new URL(route.request().url()).pathname.split('/').pop();
        server.calls.push(name);
        const state = server.status;
        if (name === 'install') state.progress = { done: 0, total: state.downloadSize };
        if (name === 'remove') Object.assign(state, { installed: false, progress: null, diskSize: 0 });
        if (name === 'ask') {
            if (!state.installed) return await route.fulfill({ status: 409, json: { error: 'The local model is not downloaded.' } });
            const { request: body, useGpu } = route.request().postDataJSON();
            server.useGpu.push(useGpu);
            server.asked.push(body);
            state.loading = !!server.load;
            const hasFailed = await server.load === 'failed';
            state.loading = false;
            if (hasFailed) return await route.fulfill({ status: 500, json: { error: 'Could not start the local model.' } });
            const answers = Object.fromEntries(Object.entries(body.questions).map(([id]) => [id, { type: 'noul', noul: 0.9 }]));
            return await route.fulfill({ json: { model: 'kev-0.8b', answers, usage: { input_tokens: 10, output_tokens: 0 } } });
        }
        await route.fulfill({ json: state });
        if (name === 'status' && state.progress && !server.isPaused) {
            if (state.progress.done >= state.downloadSize / 2) Object.assign(state, { progress: null, installed: true, diskSize: 880e6 });
            else state.progress = { ...state.progress, done: state.downloadSize / 2 };
        }
    });
    return server;
}

const panel = page => page.locator('#decision_models_local');
const openPanel = async page => {
    await page.locator('#extensions-settings-button .drawer-toggle').click();
    await page.locator('#decision_models_settings .inline-drawer-toggle').click();
};

test.describe('Local decision model', () => {
    test('is added, downloaded, asked and deleted in the panel', async ({ page }) => {
        const server = await mockLocalModel(page);
        await setupDecisions({ page });
        await openPanel(page);
        await expect(panel(page)).toBeHidden();

        await page.locator('#decision_models_add').click();
        const editor = page.locator('dialog[open]');
        await editor.locator('[data-field="service"]').selectOption({ label: 'Local' });
        await expect(editor.locator('[data-for="models"]')).toBeHidden();
        await expect(editor.locator('[data-for="url"]')).toBeHidden();
        await editor.locator('.popup-button-ok').click();

        await expect(panel(page)).toContainText('Local model not downloaded. Requires about 2 GB of memory.');
        await expect(page.locator('#decision_models_key')).toBeEmpty();
        expect(server.calls).not.toContain('install');
        expect(await run(page, '/decide quiet=true instruction="Is it raining?" Rain')).toBe('');

        await panel(page).getByText('Download', { exact: true }).click();
        await expect(panel(page)).toContainText('Downloading local model: 50%');
        await expect(panel(page)).toContainText('Local model: 880 MB on disk.');
        expect(await run(page, '/decide instruction="Is it raining?" Rain')).toBe('true');
        // The download ends with a first question, which loads the model
        expect(server.asked).toHaveLength(2);
        expect(server.asked[1].questions.q0).toEqual({ type: 'noul', instructions: 'Is it raining?' });

        await panel(page).getByText('Delete Local Model').click();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(panel(page)).toContainText('Local model not downloaded.');
    });

    test('can be deleted while another decision model is selected', async ({ page }) => {
        await mockLocalModel(page, { installed: true, diskSize: 880e6 });
        await setupDecisions({ page });
        await openPanel(page);
        await panel(page).getByText('Delete Local Model').click();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(panel(page)).toBeHidden();
    });

    test('warns before the download if there is little memory', async ({ page }) => {
        const server = await mockLocalModel(page, { memory: 4 * GB, lowMemory: true });
        await setupDecisions({ page });
        expect(await run(page, '/decision-model api=local')).toBe('kev-0.8b');
        await openPanel(page);
        await expect(panel(page).locator('[data-field="text"]')).toHaveText('Local model not downloaded.');
        await expect(panel(page).locator('.warning')).toContainText('The server has 4 GB in total');
        await panel(page).getByText('Download', { exact: true }).click();
        await expect(page.locator('dialog[open]')).toContainText('may become slow or unstable');
        await page.locator('dialog[open] .popup-button-cancel').click();
        expect(server.calls).not.toContain('install');
    });

    test('a download can be canceled', async ({ page }) => {
        const server = await mockLocalModel(page);
        server.isPaused = true;
        await setupDecisions({ page });
        await run(page, '/decision-model api=local');
        await openPanel(page);
        await panel(page).getByText('Download', { exact: true }).click();
        await panel(page).getByText('Cancel', { exact: true }).click();
        await expect(panel(page)).toContainText('Local model not downloaded.');
    });

    test('is not offered where it does not run, or to users who are not admins', async ({ page }) => {
        const server = await mockLocalModel(page, { supported: false });
        await setupDecisions({ page });
        await run(page, '/decision-model api=local');
        await openPanel(page);
        await expect(panel(page)).toContainText('The local model is not supported on this system.');
        await expect(panel(page).locator('.menu_button:visible')).toHaveCount(0);

        Object.assign(server.status, { supported: true, canManage: false });
        await run(page, '/decision-model <None> || /decision-model api=local');
        await expect(panel(page)).toContainText('Local model not downloaded.');
        await expect(panel(page).locator('.menu_button:visible')).toHaveCount(0);
    });

    test('scripts can manage it', async ({ page }) => {
        await mockLocalModel(page);
        await setupDecisions({ page });
        expect(await run(page, '/decision-model-local')).toBe('missing');
        expect(await run(page, '/decision-model-local download')).toBe('downloaded');
        expect(await run(page, '/decision-model-local')).toBe('downloaded');
        expect(await run(page, '/decision-model-local delete')).toBe('missing');
        expect(await run(page, '/decision-model-local quiet=true nonsense')).toBe('');
    });

    for (const [result, answer] of [['loaded', 'true'], ['failed', '']]) {
        test(`shows a toast until the model is ${result}`, async ({ page }) => {
            const server = await mockLocalModel(page, { installed: true, diskSize: 1 });
            await setupDecisions({ page });
            await run(page, '/decision-model api=local');
            const { promise, resolve } = Promise.withResolvers();
            server.load = promise;
            const decided = run(page, '/decide quiet=true instruction="Is it raining?" Rain');
            const toast = page.locator('.toast').filter({ hasText: 'Loading local model...' });
            await expect(toast).toBeVisible();
            await toast.click();
            for (let i = 0; i < 3; i++) await page.waitForResponse('**/api/local-decisions/status');
            await expect(toast).toHaveCount(1);
            resolve(result);
            expect(await decided).toBe(answer);
            await expect(toast).toHaveCount(0);

            server.load = null;
            await run(page, '/decide quiet=true instruction="Is it raining?" Rain');
            await expect(toast).toHaveCount(0);
        });
    }

    test('the GPU can be switched off where it can be chosen', async ({ page }) => {
        const server = await mockLocalModel(page, { installed: true, diskSize: 1 });
        await setupDecisions({ page });
        await run(page, '/decision-model api=local');
        await openPanel(page);
        await expect(panel(page)).toContainText('Local model');
        await expect(panel(page).getByLabel('Use GPU')).toBeHidden();

        Object.assign(server.status, { hasGpu: true, gpuFailed: true });
        await run(page, '/decision-model <None> || /decision-model api=local');
        await expect(panel(page)).toContainText('No usable GPU found.');
        await panel(page).getByLabel('Use GPU').uncheck();
        await expect(panel(page).getByText('No usable GPU found.')).toBeHidden();
        await run(page, '/decide instruction="Is it raining?" Rain');
        await run(page, '/decision-model-local gpu=true');
        await expect(panel(page).getByLabel('Use GPU')).toBeChecked();
        await run(page, '/decide instruction="Is it raining?" Rain');
        expect(server.useGpu).toEqual([false, true]);
    });

    test('keeps requests small enough for it', async ({ page }) => {
        const server = await mockLocalModel(page, { installed: true, diskSize: 1 });
        await setupDecisions({ page });
        await run(page, '/decision-model api=local');
        const result = await page.evaluate(async () => await SillyTavern.getContext().decisions.evaluate({
            state: 'Rain',
            questions: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`q${i}`, { type: 'boolean', instruction: `Question ${i}?` }])),
        }));
        expect(result.status).toBe('complete');
        expect(server.asked.map(x => Object.keys(x.questions).length)).toEqual([5, 5, 2]);
    });
});
