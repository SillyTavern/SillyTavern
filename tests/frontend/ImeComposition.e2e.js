import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('IME composition key handling', () => {
    test.beforeEach(testSetup.awaitST);

    test('should not submit an input popup when Enter is pressed during IME composition', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { Popup } = SillyTavern.getContext();
            let resolved = false;
            const promise = Popup.show.input('Rename', 'Enter a name', 'initial', { animation: 'none' }).then((value) => {
                resolved = true;
                return value;
            });

            const popup = Popup.util.popups.at(-1);
            const input = popup.mainInput;
            input.focus();
            input.value = '测试';

            input.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true,
                isComposing: true,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            const openAfterComposingEnter = popup.dlg.open && !popup.dlg.hasAttribute('closing') && !resolved;

            if (openAfterComposingEnter) {
                input.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter',
                    bubbles: true,
                    cancelable: true,
                    isComposing: false,
                }));
            }

            const value = await promise;
            return { openAfterComposingEnter, value };
        });

        expect(result).toEqual({
            openAfterComposingEnter: true,
            value: '测试',
        });
    });

    test('should not trigger interactable click when Enter is pressed during IME composition', async ({ page }) => {
        const result = await page.evaluate(() => {
            const container = document.createElement('div');
            container.className = 'interactable';
            container.tabIndex = 0;
            const input = document.createElement('input');
            input.type = 'text';
            container.append(input);
            document.body.append(container);

            let clicks = 0;
            container.addEventListener('click', () => {
                clicks++;
            });

            try {
                input.focus();
                input.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter',
                    bubbles: true,
                    cancelable: true,
                    isComposing: true,
                }));
                const clicksAfterComposing = clicks;

                input.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter',
                    bubbles: true,
                    cancelable: true,
                    isComposing: false,
                }));
                return { clicksAfterComposing, clicksAfterNormal: clicks };
            } finally {
                container.remove();
            }
        });

        expect(result).toEqual({
            clicksAfterComposing: 0,
            clicksAfterNormal: 1,
        });
    });

    test('should not let autocomplete hijack Enter or Escape during IME composition', async ({ page }) => {
        const qr = await page.evaluateHandle(async () => {
            const { QuickReply } = await import('./scripts/extensions/quick-reply/src/QuickReply.js');
            return QuickReply.from({ id: 1, message: '' });
        });
        const editor = page.locator('#qr--modal-message');
        const acWrap = page.locator('dialog .autoComplete-wrap');

        try {
            await qr.evaluate(qr => { void qr.showEditor(); });
            await editor.fill('/ech');
            await editor.press('Control+Space');
            await expect(acWrap).toBeVisible();

            const result = await editor.evaluate(async (textarea) => {
                textarea.focus();
                textarea.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter',
                    bubbles: true,
                    cancelable: true,
                    isComposing: true,
                }));
                await new Promise(resolve => setTimeout(resolve, 0));
                const valueAfterComposingEnter = textarea.value;
                const wrapAfterComposingEnter = Boolean(document.querySelector('dialog .autoComplete-wrap'));

                textarea.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Escape',
                    bubbles: true,
                    cancelable: true,
                    isComposing: true,
                }));
                await new Promise(resolve => setTimeout(resolve, 0));
                const wrapAfterComposingEsc = Boolean(document.querySelector('dialog .autoComplete-wrap'));

                textarea.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Escape',
                    bubbles: true,
                    cancelable: true,
                    isComposing: false,
                }));
                await new Promise(resolve => setTimeout(resolve, 0));
                const wrapAfterNormalEsc = Boolean(document.querySelector('dialog .autoComplete-wrap'));

                return {
                    valueAfterComposingEnter,
                    wrapAfterComposingEnter,
                    wrapAfterComposingEsc,
                    wrapAfterNormalEsc,
                };
            });

            expect(result).toEqual({
                valueAfterComposingEnter: '/ech',
                wrapAfterComposingEnter: true,
                wrapAfterComposingEsc: true,
                wrapAfterNormalEsc: false,
            });
        } finally {
            await qr.evaluate(qr => qr.editorPopup?.completeCancelled());
        }
    });
});
