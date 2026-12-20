import { expect, test } from '@playwright/test';
import { setupToolCallChat, WEATHER_TOOL } from './tool-call-test-utils.js';

const OTHER_TOOL = 'roll_dice';

test.describe('Tools profiles', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/');
        await setupToolCallChat(page, true, []);
        // Connecting to the provider is not part of these tests
        await page.route('**/api/backends/chat-completions/status', route => route.fulfill({ json: { data: [] } }));
        await page.evaluate(async () => {
            const { extension_settings } = await import('./scripts/extensions.js');
            Object.assign(extension_settings.connectionManager, { profiles: [], selectedProfile: null });
        });
        await addTool(page, OTHER_TOOL);
    });

    const addTool = (page, name) => page.evaluate(name => SillyTavern.getContext().registerFunctionTool({
        name, displayName: name, description: 'Test tool', parameters: { type: 'object', properties: {} }, action: () => '',
    }), name);
    const run = (page, command) => page.evaluate(command => SillyTavern.getContext().executeSlashCommandsWithOptions(command).then(x => x.pipe), command);
    const create = (page, name) => page.evaluate(async name => (await import('./scripts/tools-profiles.js')).createToolsProfile(name), name);
    const getStates = async (page, names = [WEATHER_TOOL, OTHER_TOOL]) => Promise.all(names.map(name => run(page, `/tools-state ${name}`)));
    const openDrawer = page => page.locator('#tools-settings-button .drawer-toggle').click();
    const getState = (page, title) => page.getByLabel(`State of ${title}`);

    test('turn tools on and off', async ({ page }) => {
        await run(page, `/tools-state state=off ${OTHER_TOOL}`);
        await create(page, 'Weather only');
        await run(page, `/tools-state state=demand ${OTHER_TOOL}`);
        await run(page, `/tools-state state=off ${WEATHER_TOOL}`);
        await create(page, 'Dice only');

        const id = await run(page, '/tools-profile weather only');
        expect(await getStates(page)).toEqual(['always', 'off']);
        expect(await run(page, '/tools-profile')).toBe(id);
        await run(page, '/tools-profile Dice only');
        expect(await getStates(page)).toEqual(['off', 'demand']);
        expect(await run(page, '/tools-profile <None>')).toBe('');
        expect(await getStates(page)).toEqual(['off', 'demand']);
    });

    test('keep new tools off until no profile is selected', async ({ page }) => {
        await create(page, 'Old profile');
        await addTool(page, 'new_tool');
        expect(await getStates(page, ['new_tool'])).toEqual(['off']);

        await run(page, '/tools-profile <None>');
        expect(await getStates(page, ['new_tool'])).toEqual(['always']);
        await run(page, '/tools-profile Old profile');
        expect(await getStates(page, ['new_tool', WEATHER_TOOL])).toEqual(['off', 'always']);
    });

    test('cannot turn on a blocked tool', async ({ page }) => {
        await create(page, 'All tools');
        await page.evaluate(async name => (await import('./scripts/tool-access.js')).setToolRule(`tool:${name}`, name, 'blocked'), WEATHER_TOOL);
        await run(page, '/tools-profile All tools');
        expect(await page.evaluate(async name => (await import('./scripts/tool-calling.js')).ToolManager.tools.find(tool => tool.name === name).isOffered(), WEATHER_TOOL)).toBe(false);
    });

    test('are selected by connection profiles', async ({ page }) => {
        await create(page, 'Everything');
        await run(page, '/profile-create With everything');
        await run(page, `/tools-state state=off ${WEATHER_TOOL}`);
        await create(page, 'Dice only');
        await run(page, '/profile-create With dice');
        await run(page, '/tools-profile <None>');
        await run(page, '/profile-create Without tools profile');

        await run(page, '/profile With everything');
        expect(await getStates(page)).toEqual(['always', 'always']);
        await run(page, '/profile With dice');
        expect(await getStates(page)).toEqual(['off', 'always']);
        const id = await run(page, '/tools-profile');
        await run(page, '/profile Without tools profile');
        expect(await run(page, '/tools-profile')).toBe(id);
    });

    test('are selected by a partial profile, and shown in the profile manager', async ({ page }) => {
        await create(page, 'Everything');
        await run(page, '/profile-create Story');
        await run(page, `/tools-state state=off ${WEATHER_TOOL}`);
        await create(page, 'Dice only');
        const id = await run(page, '/tools-profile');
        await run(page, `/profile-partial values={"tools-profile":"${id}"} Fewer tools`);
        await run(page, '/profile Story');
        expect(await getStates(page)).toEqual(['always', 'always']);

        await run(page, '/profile-stack-add Fewer tools');
        await expect.poll(() => getStates(page)).toEqual(['off', 'always']);
        await page.evaluate(async () => { void (await import('./scripts/extensions/connection-manager/manager/drawer.js')).mountProfileManager().open(); });
        await expect(page.locator('.cpm-library')).toContainText('Tools Profile: Dice only');
        await page.keyboard.press('Escape');
        await run(page, '/profile-stack-remove Fewer tools');
        await expect.poll(() => getStates(page)).toEqual(['always', 'always']);
    });

    test('have a ticked row in a new connection profile', async ({ page }) => {
        await create(page, 'Research');
        await page.evaluate(() => document.getElementById('create_connection_profile').click());
        const row = page.locator('dialog[open] label').filter({ hasText: 'Tools Profile:' });
        await expect(row).toContainText('Research');
        await expect(row.locator('input')).toBeChecked();
    });

    test('can be managed in the drawer', async ({ page }) => {
        const line = page.locator('.tools_profile');
        const popup = page.locator('dialog[open]');
        const confirm = async () => {
            await popup.locator('.popup-button-ok').click();
            await expect(popup).toHaveCount(0);
        };
        await openDrawer(page);
        await line.getByLabel('Save as a new tools profile').click();
        await popup.locator('.popup-input').fill('Evening');
        await confirm();
        await expect(line.locator('option:checked')).toHaveText('Evening');

        await getState(page, OTHER_TOOL).selectOption('Off');
        await line.getByText('Undo').click();
        await expect(getState(page, OTHER_TOOL)).toHaveValue('always');
        await getState(page, OTHER_TOOL).selectOption('Off');
        await line.getByText('Save', { exact: true }).click();
        await expect(line).not.toContainText('Unsaved changes');

        await line.getByLabel('Rename the tools profile').click();
        await popup.locator('.popup-input').fill('Night');
        await confirm();
        await line.getByLabel('Tools profile', { exact: true }).selectOption('None');
        await getState(page, OTHER_TOOL).selectOption('Always on');
        await line.getByLabel('Tools profile', { exact: true }).selectOption('Night');
        await expect(getState(page, OTHER_TOOL)).toHaveValue('off');

        await line.getByLabel('Delete the tools profile').click();
        await confirm();
        await expect(line.locator('option')).toHaveText(['None']);
        await expect(getState(page, OTHER_TOOL)).toHaveValue('off');
    });
});
