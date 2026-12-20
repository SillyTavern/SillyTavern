import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Popup events', () => {
    test.beforeEach(testSetup.awaitST);

    test('should let a listener answer a popup, and report the answer once it is closed', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { eventSource, eventTypes, Popup } = SillyTavern.getContext();
            const log = [];
            // The loading screen and the welcome popup of a new account are popups too
            const isOwn = (popup) => popup.content.textContent.trim() === 'A name?';
            const onOpened = (popup) => {
                if (!isOwn(popup)) return;
                log.push(['opened', popup.content.textContent.trim(), popup.dlg.open]);
                popup.mainInput.value = 'Ember';
                void popup.completeAffirmative();
            };
            const onClosed = (popup) => {
                if (!isOwn(popup)) return;
                log.push(['closed', popup.value, popup.dlg.isConnected, Popup.util.popups.includes(popup)]);
            };
            eventSource.on(eventTypes.POPUP_OPENED, onOpened);
            eventSource.on(eventTypes.POPUP_CLOSED, onClosed);
            try {
                return { answer: await Popup.show.input(null, 'A name?'), log };
            } finally {
                eventSource.removeListener(eventTypes.POPUP_OPENED, onOpened);
                eventSource.removeListener(eventTypes.POPUP_CLOSED, onClosed);
            }
        });

        expect(result).toEqual({
            answer: 'Ember',
            log: [['opened', 'A name?', true], ['closed', 'Ember', false, false]],
        });
    });

    test('should not report a popup as closed while it refuses to close', async ({ page }) => {
        const closed = await page.evaluate(async () => {
            const { eventSource, eventTypes, Popup, POPUP_TYPE } = SillyTavern.getContext();
            const results = [];
            const popup = new Popup('Sure?', POPUP_TYPE.CONFIRM, null, { onClosing: (popup) => popup.result === 1 });
            const onClosed = (closedPopup) => {
                if (closedPopup === popup) results.push(popup.result);
            };
            eventSource.on(eventTypes.POPUP_CLOSED, onClosed);
            try {
                const answered = popup.show();
                const refused = await popup.completeNegative();
                const afterRefusal = [...results];
                await popup.completeAffirmative();
                await answered;
                return { refused: refused === undefined, afterRefusal, results };
            } finally {
                eventSource.removeListener(eventTypes.POPUP_CLOSED, onClosed);
            }
        });

        expect(closed).toEqual({ refused: true, afterRefusal: [], results: [1] });
    });
});
