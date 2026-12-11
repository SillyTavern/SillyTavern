import { test, expect } from '@playwright/test';
import http from 'node:http';

// This suite saves presets and changes connection settings: explicitly opt into a disposable data root.
const dataRoot = process.env.ST_TEST_DATA_ROOT;
// eslint-disable-next-line playwright/no-skipped-test -- Refuse preset and settings writes unless the runner explicitly selects disposable data.
test.skip(!dataRoot, 'Set ST_TEST_DATA_ROOT to the disposable server data directory.');

let upstream;
let proxy;
let modelRequests = 0;

test.beforeAll(async () => {
    if (!dataRoot) return;
    // An OpenAI-compatible reverse proxy, so the connection is checked without a key or a request leaving the machine.
    upstream = http.createServer((req, res) => {
        if (req.url.endsWith('/models')) {
            modelRequests++;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ data: [{ id: 'proxy-model' }] }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    upstream.listen(0, '127.0.0.1');
    await new Promise(resolve => upstream.once('listening', resolve));
    proxy = `http://127.0.0.1:${upstream.address().port}/v1`;
});
test.afterAll(async () => { if (upstream) await new Promise(resolve => upstream.close(resolve)); });

async function openST(page) {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.SillyTavern && document.getElementById('preloader') === null);
    await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent.includes('Welcome to SillyTavern!') || SillyTavern.getContext().eventSource.autoFireLastArgs.has('app_ready'));
    const welcome = page.getByRole('dialog').filter({ hasText: 'Welcome to SillyTavern!' });
    if (await welcome.count()) await welcome.locator('.popup-button-ok').click();
    await page.evaluate(async () => {
        const { eventSource, eventTypes } = SillyTavern.getContext();
        await new Promise(resolve => eventSource.once(eventTypes.APP_READY, resolve));
    });
}

const onlineStatus = page => page.evaluate(() => SillyTavern.getContext().onlineStatus);

/** Connected, with Connect usable: the state a page should come back to by itself after a bound preset switch. */
async function expectConnected(page, requestsBefore) {
    await expect.poll(() => onlineStatus(page)).toBe('Valid');
    await expect(page.locator('#api_button_openai')).not.toHaveClass(/disabled/);
    // The page connected again rather than never having disconnected.
    expect(modelRequests).toBeGreaterThan(requestsBefore);
}

async function saveCurrentPresetAs(page, name) {
    await page.locator('#new_oai_preset').click();
    const dialog = page.locator('dialog[open]');
    await dialog.locator('textarea, input[type="text"]').first().fill(name);
    await dialog.locator('.popup-button-ok').click();
    await expect(page.locator('#settings_preset_openai option:checked')).toHaveText(name);
}

test('A preset switch with presets bound to connections reconnects by itself', async ({ page }) => {
    const names = [`Bound reconnect ${Date.now()} A`, `Bound reconnect ${Date.now()} B`];
    await openST(page);
    await page.evaluate(async proxy => {
        const { accountStorage } = await import('/scripts/util/AccountStorage.js');
        const { getStringHash } = await import('/scripts/utils.js');
        // The proxy warning is asked once per address and remembered; answer it ahead for this one.
        accountStorage.setItem(`Proxy_SkipConfirm_${getStringHash(proxy)}`, 'true');
        await SillyTavern.getContext().executeSlashCommandsWithOptions('/api openai');
        $('#openai_reverse_proxy').val(proxy).trigger('input');
        $('#bind_preset_to_connection').prop('checked', true).trigger('input');
    }, proxy);
    await page.locator('#leftNavDrawerIcon').click();
    await expect(page.locator('#settings_preset_openai')).toBeVisible();

    try {
        let requests = modelRequests;
        await page.evaluate(() => $('#api_button_openai').trigger('click'));
        await expectConnected(page, requests);

        // Save preset as selects the new preset, which applies it as a switch.
        for (const name of names) {
            requests = modelRequests;
            await saveCurrentPresetAs(page, name);
            await expectConnected(page, requests);
        }

        requests = modelRequests;
        await page.selectOption('#settings_preset_openai', { label: names[0] });
        await expectConnected(page, requests);
    } finally {
        await page.evaluate(async names => {
            const { getRequestHeaders } = SillyTavern.getContext();
            for (const name of names) {
                await fetch('/api/presets/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ apiId: 'openai', name }) });
            }
        }, names);
    }
});
