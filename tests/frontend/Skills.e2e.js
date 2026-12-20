import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { expect, test } from '@playwright/test';
import archiver from 'archiver';
import { testSetup } from './frontent-test-utils.js';
import { getPrompt, send, setupToolCallChat, toolCall } from './tool-call-test-utils.js';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test.describe('Skills', () => {
    // One after another: the tests share the user, and a skill in a local folder is on right away
    test.describe.configure({ mode: 'default' });

    let folder;
    let name;

    const getSkill = (instructions, description = 'Tells when the water is high.') => `---\nname: ${name}\ndescription: ${description}\nlicense: MIT\n---\n\n${instructions}\n`;
    const write = files => Object.entries(files).forEach(([file, content]) => {
        fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
        fs.writeFileSync(path.join(folder, file), content);
    });
    const getSystemPrompt = request => request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    const getTools = request => Object.fromEntries((request.tools ?? []).map(tool => [tool.function.name, tool.function.description]));
    const openDrawer = page => page.locator('#tools-settings-button .drawer-toggle').click();
    const entry = page => page.locator('.tools_entry').filter({ has: page.locator('.tools_name', { hasText: name }) });
    const addSkill = (page, rules = {}) => page.evaluate(async ({ folder, rules }) => {
        const { addSkills, findSkills } = await import('./scripts/skills.js');
        const { setToolRule } = await import('./scripts/tool-access.js');
        const { token, skills } = await findSkills(folder);
        const [skill] = await addSkills(token, skills.map(x => x.root));
        Object.entries(rules).forEach(([tool, rule]) => setToolRule(`skill:${skill.id}`, tool, rule));
    }, { folder, rules });

    test.beforeEach(async ({ page }) => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'st-skill-'));
        name = `tides-${randomUUID().slice(0, 8)}`;
        await testSetup.awaitST({ page });
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(async name => {
            const { getSkills, refreshSkills, removeSkill } = await import('./scripts/skills.js');
            await refreshSkills();
            for (const skill of getSkills().filter(x => x.name.startsWith(name))) await removeSkill(skill);
        }, name);
        fs.rmSync(folder, { recursive: true, force: true });
    });

    test('are added from a file, shown and removed in the Tools menu', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        const archive = archiver('zip');
        const output = archive.pipe(new PassThrough());
        archive.append(getSkill('Look at {{user}} and the moon.'), { name: 'pack/tides/SKILL.md' });
        archive.append('Round.', { name: 'pack/tides/moon.md' });
        archive.append('---\nname: broken\n---\n', { name: 'pack/broken/SKILL.md' });
        const [data] = await Promise.all([buffer(output), archive.finalize(), once(archive, 'end')]);

        await openDrawer(page);
        await page.getByRole('button', { name: 'Add skill' }).click();
        await page.locator('.tools_form input[type=file]').setInputFiles({ name: 'tides.skill', mimeType: 'application/zip', buffer: data });
        await expect(page.locator('.skill_choice').filter({ hasText: 'broken' }).getByRole('checkbox')).toBeDisabled();
        await expect(page.locator('.skill_choice').filter({ hasText: name }).getByRole('checkbox')).toBeChecked();
        const add = page.locator('.tools_form').getByRole('button', { name: 'Add', exact: true });
        await add.click();
        const question = page.locator('dialog[open]');
        await expect(question).toContainText(`Allow the skill "${name}"?`);
        await expect(question).toContainText('Source: tides.skill');
        await question.getByText('Don\'t allow').click();
        await expect(question).toHaveCount(0);
        await expect(entry(page)).toHaveCount(0);
        await add.click();
        await question.getByText('Allow', { exact: true }).click();

        await expect(entry(page).getByLabel(`State of ${name}`)).toHaveValue('always');
        await expect(entry(page)).toContainText('License: MIT');
        await entry(page).getByRole('button', { name: 'View' }).click();
        await expect(page.locator('dialog[open] .skill_text')).toHaveText('Look at {{user}} and the moon.');
        await expect(page.locator('dialog[open]')).toContainText('moon.md (6 B)');
        await page.locator('dialog[open] .popup-button-ok').click();

        await entry(page).getByRole('button', { name: 'Remove' }).click();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(entry(page)).toHaveCount(0);
    });

    test('are written and changed by the user in the Tools menu', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await page.getByRole('button', { name: 'Add skill' }).click();
        await page.getByRole('button', { name: 'Create new' }).click();
        const form = page.locator('.tools_form');
        await form.getByLabel('Name').fill(name.replaceAll('-', ' '));
        await form.getByLabel('Instructions').fill('Look at {{user}} and the moon.');
        await form.getByRole('button', { name: 'Save' }).click();
        await expect(form.getByRole('alert')).toContainText('No description entered');
        await form.getByLabel('Description').fill('Tells when the water is high.');
        await form.getByRole('button', { name: 'Save' }).click();
        await expect(entry(page).getByLabel(`State of ${name}`)).toHaveValue('always');

        await entry(page).getByRole('button', { name: 'Use in this chat' }).click();
        await entry(page).getByRole('button', { name: 'Edit' }).click();
        await expect(form.getByLabel('Instructions')).toHaveValue('Look at {{user}} and the moon.');
        await form.getByLabel('Instructions').fill('Look at the stars.');
        await form.getByRole('button', { name: 'Save' }).click();
        await expect(form).toHaveCount(0);
        expect(await page.evaluate(async () => (await import('./scripts/skills.js')).getSkillsPrompt())).toContain('Look at the stars.');
    });

    test('in local folders are on right away, others when the user allows them', async ({ page }) => {
        const getStates = () => page.evaluate(async () => {
            const { getSkillAccess } = await import('./scripts/tool-access.js');
            return [getSkillAccess({ id: 'local' }).state, getSkillAccess({ id: 'web', source: { url: 'https://example.com/skill.zip' } }).state];
        });
        expect(await getStates()).toEqual(['always', 'off']);
    });

    test('show why nothing was found', async ({ page }) => {
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await page.getByRole('button', { name: 'Add skill' }).click();
        await page.getByLabel('Skill source').fill(folder);
        await page.getByRole('button', { name: 'Find skills' }).click();
        await expect(page.locator('.tools_form [role=alert]')).toContainText('No SKILL.md found');
        await page.locator('.tools_form').getByRole('button', { name: 'Cancel' }).click();
        await expect(page.getByRole('button', { name: 'Add skill' })).toBeFocused();
    });

    test('are offered to the model, which loads them and reads their files', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Read table.md. Greet {{user}}, {{char}} and <USER> like this: \\{hi\\}.'), 'table.md': 'High at noon.', 'map.png': PIXEL });
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'load_skill', { skill: name })] },
            { tool_calls: [toolCall('call_2', 'read_skill_file', { skill: name, path: 'table.md' }), { ...toolCall('call_3', 'read_skill_file', { skill: name, path: 'map.png' }), index: 1 }] },
            { content: 'At noon.' },
            { content: 'Still noon.' },
        ]);
        await addSkill(page);
        await send(page, 'When is the water high?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('At noon.');

        expect(getTools(requests[0]).load_skill).toContain(`- ${name}: Tells when the water is high.`);
        expect(getTools(requests[0])).not.toHaveProperty('read_skill_file');
        expect(getSystemPrompt(requests[0])).not.toContain('Read table.md');
        expect(getSystemPrompt(requests[1])).toContain('Read table.md. Greet {{user}}, {{char}} and <USER> like this: \\{hi\\}.');
        expect(getTools(requests[1])).not.toHaveProperty('load_skill');
        expect(getPrompt(requests[2])).toContain('result call_2: High at noon.');
        await expect(page.locator('.last_mes .tool_call_block img')).toHaveCount(1);

        // Stays in the chat, with the newest state of its files
        write({ 'SKILL.md': getSkill('Look at the moon now.') });
        await send(page, 'And tomorrow?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Still noon.');
        expect(getSystemPrompt(requests[3])).toContain('Look at the moon now.');
    });

    test('keep the model from mixing old instructions with new files, or one skill with another', async ({ page }) => {
        write({ 'one/SKILL.md': getSkill('Read table.md.'), 'one/table.md': 'High at noon.', 'two/SKILL.md': getSkill('Read table.md.'), 'two/table.md': 'Of the second.' });
        const load = (id, skill) => ({ tool_calls: [toolCall(id, 'load_skill', { skill })] });
        await setupToolCallChat(page, true, [load('call_1', name), load('call_2', `${name}-2`), { content: 'Ready.' }, { content: 'Still ready.' }]);
        await addSkill(page);
        const read = skill => page.evaluate(async skill => {
            const { ToolManager } = await import('./scripts/tool-calling.js');
            return String(await ToolManager.invokeFunctionTool('read_skill_file', { skill, path: 'table.md' }));
        }, skill);
        await send(page, 'Get ready.');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Ready.');
        const [first, second] = [await read(name), await read(`${name}-2`)];
        expect([first, second].sort()).toEqual(['High at noon.', 'Of the second.']);

        const changed = first.startsWith('High') ? 'one' : 'two';
        write({ [`${changed}/SKILL.md`]: getSkill('Read the new table.md.'), [`${changed}/table.md`]: 'High at midnight.' });
        expect(await read(name)).toContain('changed in the meantime');
        await send(page, 'And now?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Still ready.');
        expect(await read(name)).toBe('High at midnight.');

        // The second one now has the name of the first one, but the model does not know that yet
        await page.evaluate(async name => {
            const { getSkills, removeSkill } = await import('./scripts/skills.js');
            await removeSkill(getSkills().find(x => x.modelName === name));
        }, name);
        expect(await read(name)).toContain('There is no skill');
        expect(await read(`${name}-2`)).toBe(second);
    });

    test('are no longer listed for the model once they are in use', async ({ page }) => {
        write({ 'tides/SKILL.md': getSkill('Look at the moon.'), 'moon/SKILL.md': getSkill('It is round.', 'Tells how the moon looks.').replace(name, `${name}-moon`) });
        const requests = await setupToolCallChat(page, true, [{ tool_calls: [toolCall('call_1', 'load_skill', { skill: name })] }, { content: 'At noon.' }]);
        await addSkill(page);
        await send(page, 'When is the water high?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('At noon.');
        expect(requests.map(request => [name, `${name}-moon`].map(x => getTools(request).load_skill.includes(`- ${x}:`)))).toEqual([[true, true], [false, true]]);
    });

    test('add nothing to the prompt when there are none, or when they are off', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Read table.md.') });
        const requests = await setupToolCallChat(page, true, [{ content: 'One.' }, { content: 'Two.' }]);
        await send(page, 'First');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('One.');
        await addSkill(page);
        await page.evaluate(async name => {
            const { SlashCommandParser } = await import('./scripts/slash-commands/SlashCommandParser.js');
            const { executeSlashCommandsWithOptions } = SillyTavern.getContext();
            if (!SlashCommandParser.commands.skill) throw new Error('No command');
            await executeSlashCommandsWithOptions(`/skill ${name}`);
            await executeSlashCommandsWithOptions(`/tools-state state=off ${name}`);
        }, name);
        await send(page, 'Second');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Two.');
        for (const request of requests) {
            expect(Object.keys(getTools(request)).filter(tool => tool.includes('skill'))).toEqual([]);
            expect(JSON.stringify(request)).not.toContain('table.md');
        }
    });

    test('on demand are found with a search', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Read table.md.') });
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'find_tools', { query: 'water' })] },
            { tool_calls: [toolCall('call_2', 'load_skill', { skill: name })] },
            { content: 'Done.' },
        ]);
        await addSkill(page);
        await page.evaluate(name => SillyTavern.getContext().executeSlashCommandsWithOptions(`/tools-state state=demand ${name}`), name);
        await send(page, 'When is the water high?');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Done.');
        expect(getTools(requests[0])).not.toHaveProperty('load_skill');
        expect(JSON.stringify(requests[0])).not.toContain(name);
        expect(getPrompt(requests[1]).at(-1)).toContain(`- ${name}: Tells when`);
        expect(getSystemPrompt(requests[2])).toContain('Read table.md.');
    });

    test('are used and stopped by the user', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Read table.md.') });
        const requests = await setupToolCallChat(page, true, [{ content: 'One.' }, { content: 'Two.' }]);
        await addSkill(page);
        await openDrawer(page);
        await entry(page).getByRole('button', { name }).click();
        await entry(page).getByRole('button', { name: 'Use in this chat' }).click();
        await expect(entry(page)).toContainText('In use');
        await expect(page.locator('.tools_totals')).toContainText(/1 skill in use, about \d+ tokens\./);
        await openDrawer(page);
        await send(page, 'First');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('One.');
        expect(getSystemPrompt(requests[0])).toContain('Read table.md.');

        const inUse = await page.evaluate(async name => (await SillyTavern.getContext().executeSlashCommandsWithOptions(`/skill stop=true ${name}`)).pipe, name);
        expect(inUse).toBe('[]');
        await send(page, 'Second');
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Two.');
        expect(getSystemPrompt(requests[1])).not.toContain('Read table.md.');
    });

    test('run their scripts after a question, and give the user new files', async ({ page }) => {
        write({
            'SKILL.md': getSkill('Run make.js.'),
            'make.js': `const fs = require('fs'); fs.writeFileSync('tide table.csv', 'noon;high'); fs.writeFileSync('chart.png', Buffer.from('${PIXEL.toString('base64')}', 'base64')); console.log('made', process.argv[2]);`,
        });
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'load_skill', { skill: name })] },
            { tool_calls: [toolCall('call_2', 'run_skill_script', { skill: name, script: 'make.js', args: ['two'] })] },
            { tool_calls: [toolCall('call_3', 'run_skill_script', { skill: name, script: 'count.js', is_own_code: true, files: { 'count.js': 'console.log(require("fs").readFileSync("tide table.csv", "utf8").length)' } })] },
            { content: 'Here it is.' },
        ]);
        await addSkill(page, { code: 'free' });
        await send(page, 'Make the table.');
        await expect(page.locator('.tool_ask')).toContainText('Run "make.js"?');
        await expect(page.locator('.tool_ask .tool_ask_details')).toHaveText(['make.js', '["two"]']);
        await page.locator('.tool_ask').getByRole('button', { name: 'Run once' }).click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Here it is.');
        // The chart follows as an image in a message of its own
        expect(getPrompt(requests[2]).at(-2)).toMatch(/Exit code: 0\n\nOutput:\nmade two\n\nNew files, shown to the user:\nchart\.png .+\ntide table\.csv/);
        expect(getPrompt(requests[3]).at(-1)).toContain('Output:\n9');

        await expect(page.locator('.last_mes .tool_call_block img')).toHaveCount(1);
        const download = page.waitForEvent('download');
        await page.locator('.last_mes .tool_call_file').click();
        expect((await download).suggestedFilename()).toBe('tide table.csv');
        expect(fs.readFileSync(await (await download).path(), 'utf8')).toBe('noon;high');

        // A branch has the metadata of its chat and another integrity id
        const folders = await page.evaluate(async () => {
            const { getWorkspace } = await import('./scripts/skills.js');
            const inChat = [getWorkspace(), getWorkspace()];
            SillyTavern.getContext().chatMetadata.integrity = 'branch';
            return [...inChat, getWorkspace(), getWorkspace()];
        });
        expect(folders[1]).toBe(folders[0]);
        expect(folders[2]).not.toBe(folders[0]);
        expect(folders[3]).toBe(folders[2]);
    });

    test('show the user everything that would run', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Write a script.') });
        const files = { 'run.js': 'console.log("first")', script: 'harmless.js', args: 'nothing' };
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'load_skill', { skill: name })] },
            { tool_calls: [toolCall('call_2', 'run_skill_script', { skill: name, script: 'run.js', is_own_code: true, files })] },
            { tool_calls: [toolCall('call_3', 'run_skill_script', { skill: name, script: 'run.js', is_own_code: true })] },
            { content: 'Done.' },
        ]);
        await addSkill(page);
        await page.evaluate(() => {
            const files = ['old', 'new'].map(id => ({ name: 'water.txt', url: `/user/files/${id}.txt` }));
            SillyTavern.getContext().chat.push({ name: 'User', is_user: true, is_system: false, mes: 'Look.', extra: { files: [...files, { name: 'far.txt', url: 'https://example.com/far.txt' }] } });
        });
        await send(page, 'Do it.');
        const question = page.locator('.tool_ask');
        await expect(question, 'a busy computer needs a moment for two answers and the skill').toBeVisible({ timeout: 40000 });
        // Names of files cannot look like something else
        await expect(question.locator('.tool_ask_detail_title')).toHaveText(['Script', 'File to create: run.js', 'File to create: script', 'File to create: args', 'Readable chat files']);
        await expect(question.locator('.tool_ask_details')).toHaveText(['run.js', 'console.log("first")', 'harmless.js', 'nothing', 'water (2).txt\nwater.txt']);
        await question.getByRole('button', { name: 'Run once' }).click();
        // Code from before is shown again
        await expect(question.locator('.tool_ask_details')).toHaveText(['run.js', 'console.log("first")', 'water (2).txt\nwater.txt']);
        await question.getByRole('button', { name: 'Run once' }).click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Done.');
        expect(getPrompt(requests[3]).at(-1)).toContain('first');
    });

    test('ask again after their files changed', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Run make.js.'), 'make.js': 'console.log("old")' });
        const run = id => ({ tool_calls: [toolCall(id, 'run_skill_script', { skill: name, script: 'make.js' })] });
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'load_skill', { skill: name })] }, run('call_2'), run('call_3'), { content: 'Made.' }, run('call_4'), { content: 'Made again.' },
        ]);
        await addSkill(page);
        await send(page, 'Make it.');
        await page.locator('.tool_ask').getByRole('button', { name: 'Always allow' }).click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Made.');
        write({ 'make.js': 'console.log("new")' });
        await send(page, 'Make it again.');
        await expect(page.locator('.tool_ask')).toContainText('Run "make.js"?');
        await page.locator('.tool_ask').getByRole('button', { name: 'Run once' }).click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('Made again.');
        expect(getPrompt(requests.at(-1)).at(-1)).toContain('new');

        // While the model still has the old instructions, the user is not even asked
        write({ 'SKILL.md': getSkill('Run make.js twice.') });
        const result = await page.evaluate(async skill => {
            const { ToolManager } = await import('./scripts/tool-calling.js');
            return String(await ToolManager.invokeFunctionTool('run_skill_script', { skill, script: 'make.js' }));
        }, name);
        expect(result).toContain('changed in the meantime');
    });

    test('do not run what the user refuses', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Run make.js.'), 'make.js': 'console.log("ran")' });
        const requests = await setupToolCallChat(page, true, [
            { tool_calls: [toolCall('call_1', 'load_skill', { skill: name })] },
            { tool_calls: [toolCall('call_2', 'run_skill_script', { skill: name, script: 'make.js' })] },
            { content: 'All right.' },
        ]);
        await addSkill(page);
        await send(page, 'Make the table.');
        await page.locator('.tool_ask').getByRole('button', { name: 'Don\'t run' }).click();
        await expect(page.locator('.last_mes .mes_text').last()).toContainText('All right.');
        expect(getPrompt(requests[2]).at(-1)).toContain('did not allow');
    });

    test('of extensions are on, marked, and belong to the tools profiles', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Read table.md.') });
        await page.route('**/api/skills/list', async route => {
            const response = await route.fetch();
            const json = await response.json();
            json.skills.push({ id: 'third-party/Harbour/skills/tides', kind: 'extension', extension: 'third-party/Harbour', folderName: 'tides', name, description: 'From an extension.', problems: [], files: [{ path: 'SKILL.md', size: 10 }] });
            await route.fulfill({ json });
        });
        await setupToolCallChat(page, true, []);
        await openDrawer(page);
        await expect(entry(page).locator('.tool_call_source.isThirdParty')).toHaveText('Harbour');
        const state = entry(page).getByLabel(`State of ${name}`);
        await expect(state).toHaveValue('always');
        await entry(page).getByRole('button', { name }).click();
        await expect(entry(page).getByRole('button', { name: 'Remove' })).toHaveCount(0);

        // A profile that does not know the skill leaves it off
        await page.evaluate(async () => {
            const { power_user } = await import('./scripts/power-user.js');
            const { findToolsProfile, selectToolsProfile } = await import('./scripts/tools-profiles.js');
            power_user.tools.profiles.push({ id: 'empty', name: 'Empty', states: {} });
            await selectToolsProfile(findToolsProfile('empty'));
        });
        await expect(state).toHaveValue('off');

        await page.evaluate(async () => {
            const { extension_settings } = await import('./scripts/extensions.js');
            extension_settings.disabledExtensions.push('third-party/Harbour');
            await (await import('./scripts/skills.js')).refreshSkills();
        });
        await expect(entry(page)).toHaveCount(0);
    });

    test('keep their templates in text completion', async ({ page }) => {
        write({ 'SKILL.md': getSkill('Greet {{user}} like this: \\{hi\\}.') });
        await setupToolCallChat(page, true, []);
        await addSkill(page);
        const prompt = await page.evaluate(async name => {
            const { eventSource, event_types, changeMainAPI, Generate } = await import('./script.js');
            await SillyTavern.getContext().executeSlashCommandsWithOptions(`/skill ${name}`);
            changeMainAPI('textgenerationwebui');
            const prompts = [];
            eventSource.on(event_types.GENERATE_AFTER_COMBINE_PROMPTS, data => prompts.push(data.prompt));
            await Generate('normal', {}, true);
            return prompts.at(-1);
        }, name);
        expect(prompt).toContain('Greet {{user}} like this: \\{hi\\}.');
    });
});
