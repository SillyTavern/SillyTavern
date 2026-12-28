import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('Quick Reply set choices are rendered only when changing a linked set', async ({ page }) => {
    await page.evaluate(async () => {
        const { QuickReplyConfig } = await import('./scripts/extensions/quick-reply/src/QuickReplyConfig.js');
        const { QuickReplySet } = await import('./scripts/extensions/quick-reply/src/QuickReplySet.js');

        // Render a synthetic configuration without saving the application's settings.
        const sets = Array.from({ length: 60 }, (_, index) => QuickReplySet.from({
            name: 'QR set ' + String(59 - index).padStart(2, '0'),
        }));
        QuickReplySet.list = sets;

        const root = document.createElement('div');
        root.id = 'qr-set-rendering-test';
        root.style.cssText = 'position: fixed; top: 0; left: 0; z-index: 1000; max-height: 80vh; overflow: auto;';
        root.dataset.updates = '0';
        const add = document.createElement('button');
        add.className = 'qr--setListAdd';
        const list = document.createElement('div');
        list.className = 'qr--setList';
        root.append(add, list);
        document.body.append(root);

        const config = QuickReplyConfig.from({
            scope: 'global',
            setList: sets.slice(0, 50).map(set => ({ set: set.name, isVisible: true })),
        });
        config.onUpdate = () => {
            root.dataset.updates = String(Number(root.dataset.updates) + 1);
            root.dataset.selected = config.setList[0].toJSON().set;
        };
        config.renderSettingsInto(root);
    });

    const root = page.locator('#qr-set-rendering-test');
    const linkedSets = root.locator('.qr--set');
    await expect(linkedSets).toHaveCount(50);
    await expect(root.locator('option')).toHaveCount(0);

    const picker = linkedSets.first();
    await expect(picker).toHaveText('QR set 59');
    await picker.click();

    const popup = page.locator('.popup[open]');
    const select = popup.locator('select');
    await expect(select.locator('option')).toHaveCount(60);
    await expect(select.locator('option').first()).toHaveText('QR set 00');
    await expect(select).toHaveValue('QR set 59');
    await select.selectOption('QR set 00');
    await popup.locator('.popup-button-ok').click();

    await expect(picker).toHaveText('QR set 00');
    await expect(root).toHaveAttribute('data-updates', '1');
    await expect(root).toHaveAttribute('data-selected', 'QR set 00');
    await expect(root.locator('option')).toHaveCount(0);

    await picker.click();
    await expect(select).toHaveValue('QR set 00');
    await select.selectOption('QR set 01');
    await popup.locator('.popup-button-cancel').click();
    await expect(popup).toHaveCount(0);
    await expect(picker).toHaveText('QR set 00');
    await expect(root).toHaveAttribute('data-updates', '1');
});
