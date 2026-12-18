import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

const name = 'Test lorebook';

function book(content) {
    return { entries: { 0: { uid: 0, constant: true, position: 0, characterFilter: [], content } } };
}

function requestedName(request) {
    return request.method() === 'GET' ? new URL(request.url()).searchParams.get('name') : request.postDataJSON()?.name;
}

async function mockBooks(page, ...names) {
    const books = new Map(names.map(name => [name, book('Server copy.')]));
    await page.route('**/api/worldinfo/get*', route => {
        const name = requestedName(route.request());
        return books.has(name) ? route.fulfill({ json: books.get(name) }) : route.continue();
    });
    await page.route('**/api/worldinfo/edit', route => {
        const { name, data } = route.request().postDataJSON();
        if (!books.has(name)) return route.continue();
        books.set(name, data);
        return route.fulfill({ json: { ok: true } });
    });
    return books;
}

async function saveInTab(page, name, content, immediately) {
    await page.evaluate(async ({ name, data, immediately }) => {
        const { saveWorldInfo } = await import('./scripts/world-info.js');
        await saveWorldInfo(name, data, immediately);
    }, { name, data: book(content), immediately });
}

async function generatePrompt(page, name) {
    return page.evaluate(async (name) => {
        const { chat_metadata } = await import('./script.js');
        const { METADATA_KEY, getWorldInfoPrompt } = await import('./scripts/world-info.js');
        chat_metadata[METADATA_KEY] = name;
        const prompt = await getWorldInfoPrompt(['Who guards the gate?'], 4096, false);
        return prompt.worldInfoString;
    }, name);
}

async function holdBookRequest(page, url, name) {
    let capture;
    const intercepted = new Promise(resolve => { capture = resolve; });
    await page.route(url, route => {
        if (requestedName(route.request()) === name) {
            capture(route);
        } else {
            return route.fallback();
        }
    });
    return { intercepted };
}

test.beforeEach(testSetup.awaitST);

test('a generation sees lorebook changes made outside the current tab', async ({ page }) => {
    const books = await mockBooks(page, name);
    expect(await generatePrompt(page, name)).toContain('Server copy.');
    books.set(name, book('Vane is on leave.'));
    expect(await generatePrompt(page, name)).toContain('Vane is on leave.');
});

test('a refresh migrates and saves legacy character filters', async ({ page }) => {
    const books = await mockBooks(page, name);
    await generatePrompt(page, name);

    const legacy = book('Updated outside the tab.');
    legacy.entries[0].characterFilter = { names: ['Alice'], tags: [], isExclude: true };
    books.set(name, legacy);
    await generatePrompt(page, name);

    await expect.poll(() => books.get(name).entries[0].characterFilter).toEqual([
        { type: 'character', name: 'Alice', state: 'excluded' },
    ]);
});

test('a generation uses a local lorebook edit while the save is in flight', async ({ page }) => {
    await mockBooks(page, name);
    expect(await generatePrompt(page, name)).toContain('Server copy.');

    const { intercepted } = await holdBookRequest(page, '**/api/worldinfo/edit', name);
    await saveInTab(page, name, 'Edited locally.', false);
    const request = await intercepted;
    try {
        expect(await generatePrompt(page, name)).toContain('Edited locally.');
    } finally {
        await request.fallback();
    }
});

test('a late read cannot overwrite edits made after the request started', async ({ page }) => {
    const books = await mockBooks(page, name);
    const { intercepted } = await holdBookRequest(page, '**/api/worldinfo/get*', name);
    const prompt = generatePrompt(page, name);
    const read = await intercepted;
    const earlierVersion = books.get(name);
    await saveInTab(page, name, 'Newer edit.', true);
    await read.fulfill({ json: earlierVersion });
    expect(await prompt).toContain('Newer edit.');
});

test('debounced edits to different lorebooks are both saved and can be refreshed', async ({ page }) => {
    const other = 'Second test lorebook';
    const books = await mockBooks(page, name, other);
    await saveInTab(page, name, 'First edit.', false);
    await saveInTab(page, other, 'Second edit.', false);
    await expect.poll(() => [...books.values()].map(data => data.entries[0].content)).toEqual(['First edit.', 'Second edit.']);

    books.set(name, book('First book updated elsewhere.'));
    expect(await generatePrompt(page, name)).toContain('First book updated elsewhere.');
});
