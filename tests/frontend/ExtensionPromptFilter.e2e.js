import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Extension prompt filter', () => {
    test.beforeEach(testSetup.awaitST);

    test('a prompt whose filter returns false is left out', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { setExtensionPrompt, getExtensionPrompt, extension_prompts, extension_prompt_types, extension_prompt_roles } = await import('./script.js');
            const keys = ['filter_test_sync_true', 'filter_test_sync_false', 'filter_test_async_true', 'filter_test_async_false', 'filter_test_none'];
            const depth = 9000;
            const role = extension_prompt_roles.SYSTEM;

            try {
                setExtensionPrompt(keys[0], 'sync-true', extension_prompt_types.IN_CHAT, depth, false, role, () => true);
                setExtensionPrompt(keys[1], 'sync-false', extension_prompt_types.IN_CHAT, depth, false, role, () => false);
                setExtensionPrompt(keys[2], 'async-true', extension_prompt_types.IN_CHAT, depth, false, role, async () => true);
                setExtensionPrompt(keys[3], 'async-false', extension_prompt_types.IN_CHAT, depth, false, role, async () => false);
                setExtensionPrompt(keys[4], 'no-filter', extension_prompt_types.IN_CHAT, depth, false, role);

                return await getExtensionPrompt(extension_prompt_types.IN_CHAT, depth, '\n', role, false);
            } finally {
                for (const key of keys) {
                    delete extension_prompts[key];
                }
            }
        });

        expect(result.split('\n')).toEqual(['async-true', 'no-filter', 'sync-true']);
    });

    test('matching filters run in key order and changes apply on the next lookup', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { setExtensionPrompt, getExtensionPrompt, extension_prompts, extension_prompt_types, extension_prompt_roles } = await import('./script.js');
            const position = extension_prompt_types.IN_CHAT;
            const role = extension_prompt_roles.USER;
            const depth = 9001;
            const calls = [];
            const lookup = () => getExtensionPrompt(position, depth, '|', role, false);

            try {
                setExtensionPrompt('order_test_2', 'second', position, depth, false, role, () => {
                    calls.push('second');
                    return true;
                });
                setExtensionPrompt('order_test_10', 'first', position, depth, false, role, async () => {
                    calls.push('first');
                    delete extension_prompts.order_test_2;
                    return true;
                });
                setExtensionPrompt('order_test_other', 'other', position, depth + 1, false, role, () => {
                    calls.push('other');
                    return true;
                });

                return { first: await lookup(), next: await lookup(), calls };
            } finally {
                delete extension_prompts.order_test_2;
                delete extension_prompts.order_test_10;
                delete extension_prompts.order_test_other;
            }
        });

        expect(result).toEqual({ first: 'first|second', next: 'first', calls: ['first', 'second', 'first'] });
    });
});
