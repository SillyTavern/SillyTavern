import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Deleted checkpoint', () => {
    test.beforeEach(testSetup.awaitST);

    test('does not recreate a deleted checkpoint chat when its flag is clicked', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { selectCharacterById, getCurrentChatId, characters, getCharacters, getRequestHeaders } = await import('./script.js');
            const ctx = window.SillyTavern.getContext();
            const commands = ctx.SlashCommandParser.commands;
            const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

            async function waitFor(condition, timeoutMs = 5000, intervalMs = 50) {
                const start = Date.now();
                while (Date.now() - start < timeoutMs) {
                    if (await condition()) return true;
                    await delay(intervalMs);
                }
                throw new Error('Timed out waiting for condition');
            }

            async function listChats(avatar) {
                const response = await fetch('/api/characters/chats', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ avatar_url: avatar, simple: true }),
                });
                const data = await response.json();
                return Object.values(data).map(x => x.file_name.replace('.jsonl', ''));
            }

            // A fresh account runs onboarding on load: dismiss its popup.
            for (let i = 0; i < 10; i++) {
                const okButton = document.querySelector('.popup:popover-open .popup-button-ok, dialog[open] .popup-button-ok');
                if (!okButton) break;
                okButton.click();
                await delay(300);
            }

            const formData = new FormData();
            formData.append('ch_name', 'STAGE_REPRO_DELETED_CHECKPOINT');
            formData.append('first_mes', 'Hello there');
            const createResponse = await fetch('/api/characters/create', {
                method: 'POST',
                headers: getRequestHeaders({ omitContentType: true }),
                body: formData,
            });
            if (!createResponse.ok) {
                throw new Error(`Failed to create character: ${createResponse.status}`);
            }
            const avatar = await createResponse.text();

            try {
                await getCharacters();
                const characterId = characters.findIndex(x => x.avatar === avatar);
                await selectCharacterById(characterId);
                await waitFor(() => ctx.chat.length > 0 && document.querySelector('.mes[mesid="0"]') !== null);
                const mainChatId = getCurrentChatId();

                const checkpointName = 'Deleted checkpoint';
                const created = await commands['checkpoint-create'].callback({ mesId: '0' }, checkpointName);
                await waitFor(async () => (await listChats(avatar)).includes(checkpointName));

                const deleteResponse = await fetch('/api/chats/delete', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ chatfile: `${checkpointName}.jsonl`, avatar_url: avatar }),
                });

                const flag = /** @type {HTMLElement} */ (document.querySelector('.mes[mesid="0"] .mes_bookmark'));
                flag.click();
                await delay(1500);
                const chatAfterClick = getCurrentChatId();

                const goResult = await commands['checkpoint-go'].callback({ mesId: '0' }, '');
                await delay(500);

                return {
                    created,
                    checkpointName,
                    deleted: deleteResponse.ok,
                    mainChatId,
                    chatAfterClick,
                    chatAfterGo: getCurrentChatId(),
                    goResult,
                    recreated: (await listChats(avatar)).includes(checkpointName),
                };
            } finally {
                await fetch('/api/characters/delete', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ avatar_url: avatar, delete_chats: true }),
                });
            }
        });

        expect(result.created).toBe(result.checkpointName);
        expect(result.deleted).toBe(true);
        expect(result.chatAfterClick).toBe(result.mainChatId);
        expect(result.chatAfterGo).toBe(result.mainChatId);
        expect(result.goResult).toBe('');
        expect(result.recreated).toBe(false);
    });
});
