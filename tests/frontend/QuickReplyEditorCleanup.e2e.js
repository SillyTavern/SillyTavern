import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('closing and reopening the quick reply editor releases its measuring elements', async ({ page }) => {
    const qr = await page.evaluateHandle(async () => {
        const { QuickReply } = await import('./scripts/extensions/quick-reply/src/QuickReply.js');
        return QuickReply.from({ id: 1, message: '/echo hello' });
    });
    const measurement = page.locator('body > div').filter({ hasText: /^\/ech$/ });
    const editor = page.locator('#qr--modal-message');
    for (let i = 0; i < 2; i++) {
        await qr.evaluate(qr => { void qr.showEditor(); });
        await editor.fill('/ech');
        await editor.press('Control+Space');
        await expect(page.locator('dialog .autoComplete-wrap')).toBeVisible();
        await qr.evaluate(qr => qr.getEditorPosition(0, 1));
        await expect(measurement).toHaveCount(2);

        // Running a script can veto a close. Both cursor measurements must remain usable.
        await qr.evaluate(async qr => {
            qr.editorPopup.onClosing = () => false;
            await qr.editorPopup.completeAffirmative();
            qr.editorPopup.onClosing = null;
        });
        await expect(editor).toBeVisible();
        await expect(measurement).toHaveCount(2);

        await qr.evaluate(qr => qr.editorPopup.completeAffirmative());
        await expect(editor).toHaveCount(0);
        await expect(measurement).toHaveCount(0);
    }
});

test('a pending suggestion cannot reopen a disposed autocomplete', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { setSlashCommandAutoComplete } = await import('./scripts/slash-commands.js');
        const input = document.createElement('textarea');
        (document.querySelector('dialog[open]') ?? document.body).append(input);
        input.value = '/ech';
        input.focus();
        const ac = await setSlashCommandAutoComplete(input, true);
        const getNameAt = ac.getNameAt;
        let requested = false;
        let resume;
        const pending = new Promise(resolve => { resume = resolve; });
        ac.getNameAt = async (...args) => {
            requested = true;
            await pending;
            return getNameAt(...args);
        };
        const showing = ac.show(false, true);
        ac.dispose();
        input.remove();
        resume();
        await showing;
        return { requested, active: ac.isActive };
    });
    expect(result).toEqual({ requested: true, active: false });
});
