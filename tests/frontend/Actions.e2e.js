import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Actions', () => {
    test.beforeEach(testSetup.awaitST);

    test('should show a registered action in each place, run it, and remove it again', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { actions, addOneMessage, chat } = SillyTavern.getContext();
            const calls = [];
            const own = (place, options) => actions.list(place, options).filter(action => action.id?.startsWith('action-test:'));
            const message = { name: 'Ember', mes: 'Hello', is_user: false, extra: {} };
            const firstId = chat.push(message) - 1;
            addOneMessage(message, { forceId: firstId });

            const handles = ['wand', 'message', 'input'].map(place => actions.register(`action-test:${place}`, {
                place, label: `${place} <b>action</b>`, icon: 'fa-list', run: (target) => calls.push([place, target]),
            }));

            const secondId = chat.push({ ...message }) - 1;
            addOneMessage(chat[secondId], { forceId: secondId });

            const listed = [own('wand'), own('message', { messageId: firstId }), own('message', { messageId: secondId }), own('input')].flat();
            listed.forEach(action => action.run());
            handles.forEach(handle => handle.unregister());
            handles.forEach(handle => handle.unregister());

            return {
                listed: listed.map(({ id, label, icon }) => ({ id, label, icon })),
                calls,
                expectedCalls: [['wand', {}], ['message', { messageId: firstId }], ['message', { messageId: secondId }], ['input', {}]],
                left: document.querySelectorAll('[data-action-id^="action-test:"]').length,
            };
        });

        const listed = (place) => ({ id: `action-test:${place}`, label: `${place} <b>action</b>`, icon: 'fa-solid fa-list' });
        expect(result.listed).toEqual([listed('wand'), listed('message'), listed('message'), listed('input')]);
        expect(result.calls).toEqual(result.expectedCalls);
        expect(result.left).toBe(0);
    });

    test('should list buttons that were added to the page directly, without hidden ones and containers', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { actions } = SillyTavern.getContext();
            let clicks = 0;
            const container = document.createElement('div');
            container.className = 'interactable';
            container.innerHTML = `
                <div class="list-group-item test-entry"><i class="fa-solid fa-dice"></i> Roll
                    dice</div>
                <div class="list-group-item test-entry" style="display: none">Hidden</div>`;
            container.addEventListener('click', () => clicks++);
            document.getElementById('extensionsMenu').append(container);
            const button = document.createElement('div');
            button.className = 'fa-solid fa-book';
            button.title = 'Dictionary';
            document.getElementById('rightSendForm').prepend(button);

            try {
                const wand = actions.list('wand').filter(({ element }) => container.contains(element));
                wand.forEach(action => action.run());
                const plain = ({ id, label, icon }) => ({ id, label, icon });
                return { wand: wand.map(plain), input: actions.list('input').filter(({ element }) => element === button).map(plain), clicks };
            } finally {
                container.remove();
                button.remove();
            }
        });

        expect(result).toEqual({
            wand: [{ id: null, label: 'Roll dice', icon: 'fa-solid fa-dice' }],
            input: [{ id: null, label: 'Dictionary', icon: 'fa-solid fa-book' }],
            clicks: 1,
        });
    });

    test('should list buttons anywhere around the chat input, without Quick Replies', async ({ page }) => {
        const result = await page.evaluate(() => {
            const { actions } = SillyTavern.getContext();
            const before = new Set(actions.list('input').map(({ element }) => element));
            const row = document.createElement('div');
            row.innerHTML = `
                <div class="interactable fa-solid fa-book" title="Guides"><span>0</span></div>
                <div id="qr--bar"><div class="interactable">Quick Reply</div></div>`;
            document.getElementById('nonQRFormItems').after(row);

            try {
                return actions.list('input').filter(({ element }) => !before.has(element)).map(({ id, label, icon }) => ({ id, label, icon }));
            } finally {
                row.remove();
            }
        });

        expect(result).toEqual([{ id: null, label: 'Guides', icon: 'fa-solid fa-book' }]);
    });

    test('should refuse an incomplete or duplicate action', async ({ page }) => {
        const errors = await page.evaluate(() => {
            const { actions } = SillyTavern.getContext();
            const valid = { place: 'wand', label: 'Test', run: () => { } };
            const getError = (callback) => {
                try {
                    callback();
                    return null;
                } catch (error) {
                    return error.message;
                }
            };
            const handle = actions.register('action-test:valid', valid);
            try {
                return [
                    getError(() => actions.register('action-test:valid', valid)),
                    getError(() => actions.register('', valid)),
                    getError(() => actions.register('action-test:place', { ...valid, place: 'toString' })),
                    getError(() => actions.register('action-test:label', { ...valid, label: '' })),
                    getError(() => actions.register('action-test:run', { ...valid, run: undefined })),
                ];
            } finally {
                handle.unregister();
            }
        });

        expect(errors).toEqual([
            'Action action-test:valid is already registered.',
            'An action needs an ID.',
            'Unknown action place "toString". Use one of: wand, message, input.',
            'An action needs a label.',
            'An action needs a run function.',
        ]);
    });
});
