import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

async function openApp(page) {
    await testSetup.awaitST({ page });
    // A new account completes onboarding before APP_INITIALIZED.
    await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('Welcome to SillyTavern!')
        || SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.getByRole('dialog').filter({ hasText: 'Welcome to SillyTavern!' });
    if (await welcome.count()) await welcome.locator('.popup-button-ok').click();
}

test('an extension source uses native pickers, prompts and temporary command overrides', async ({ page }) => {
    const name = 'third-party/test-image-source';
    await page.route('**/api/extensions/discover', async route => {
        const response = await route.fetch();
        await route.fulfill({ json: [...await response.json(), { name, type: 'local' }] });
    });
    await page.route(`**/extensions/${name}/manifest.json`, route => route.fulfill({
        json: { display_name: 'Test source', js: 'index.js', hooks: { activate: 'activate' } },
    }));
    await page.route(`**/extensions/${name}/index.js`, route => route.fulfill({
        contentType: 'text/javascript',
        body: `export function activate() {
            const { eventSource, eventTypes } = SillyTavern.getContext();
            eventSource.on(eventTypes.SD_SOURCE_REGISTRATION, ({ register }) => register({
                id: 'test-image', label: 'Fixture', controls: ['sampler', 'seed'],
                loadOptions: async () => ({
                    model: [
                        { value: 'm1', text: 'First' },
                        { value: 'm2', text: 'Second', defaults: { steps: 8, scale: 1 } },
                    ],
                    sampler: [{ value: 'fast', text: 'Fast' }],
                }),
                generate: async ({ prompt, negativePrompt, settings, signal }) => {
                    document.body.dataset.imageRequest = JSON.stringify({ prompt, negativePrompt, settings, stopped: signal.aborted });
                    return { format: 'png', data: 'Zml4dHVyZQ==' };
                },
            }));
        }`,
    }));
    await page.route('**/api/images/upload', route => route.fulfill({ json: { path: '/fixture.png' } }));
    await openApp(page);
    await expect(page.locator('#sd_source option[value="test-image"]')).toHaveCount(1);
    const result = await page.evaluate(async () => {
        const { executeSlashCommandsWithOptions, extensionSettings } = SillyTavern.getContext();
        const run = async command => (await executeSlashCommandsWithOptions(command)).pipe;
        const original = extensionSettings.sd.source;
        try {
            await run('/sd-source test-image');
            $('#sd_model').val('m2').trigger('change');
            const url = await run('/sd quiet=true extend=false seed=0 steps=12 negative=fog blue boat');
            return { url, request: JSON.parse(document.body.dataset.imageRequest), steps: extensionSettings.sd.steps };
        } finally {
            await run('/sd-source ' + original);
        }
    });
    expect(result.url).toBe('/fixture.png');
    expect(result.steps).toBe(8);
    expect(result.request.prompt).toContain('blue boat');
    expect(result.request.negativePrompt).toContain('fog');
    expect(result.request.stopped).toBe(false);
    expect(result.request.settings).toMatchObject({ model: 'm2', sampler: 'fast', steps: 12, scale: 1, seed: 0 });
    expect(result.request.settings).not.toHaveProperty('auto_auth');
});
