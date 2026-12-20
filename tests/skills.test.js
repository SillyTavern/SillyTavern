/* eslint-disable playwright/no-standalone-expect, playwright/expect-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import archiver from 'archiver';
import express from 'express';
import multer from 'multer';
import tar from 'tar-stream';
import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
process.env.SILLYTAVERN_SKILLS_ALLOWSCRIPTS = 'true';
process.env.ST_TEST_UNRELATED = 'belongs to SillyTavern';

/** Answers of websites by their address. Anything else is not there. */
const web = new Map();
const requested = [];
/** How the agents of the requests are picked */
const agents = [];
jest.unstable_mockModule('node-fetch', () => ({
    default: async (url, { agent }) => {
        requested.push(String(url));
        agents.push(agent);
        const body = web.get(String(url));
        return new Response(body ?? 'Not found', { status: body ? 200 : 404 });
    },
}));
const { router } = await import('../src/endpoints/skills.js');
const { SkillStore } = await import('../src/skills/store.js');
const { getUntrustedRequestAgent } = await import('../src/private-request-filter.js');

const getSkill = (name, text = 'Do it well.', more = '') => `---\nname: ${name}\ndescription: Helps with ${name}.\n${more}---\n\n${text}\n`;
const WORKSPACE = '11111111-2222-4333-8444-555555555555';
const GITHUB = 'https://api.github.com/repos/harbour/skills/commits/';
const folders = [];
let root;
let api;
let base;
let admin = true;

const newFolder = () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'st-skills-'));
    folders.push(folder);
    return folder;
};
const write = (folder, files) => Object.entries(files).forEach(([name, content]) => {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), content);
});
const getDirectories = () => Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, name]) => [key, path.join(root, name)]));
const ask = async (route, body = {}, options = {}) => {
    const response = await fetch(`${base}/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...options });
    return { status: response.status, ...await response.json() };
};
const zip = async files => {
    const archive = archiver('zip');
    const chunks = [];
    archive.on('data', chunk => chunks.push(chunk));
    Object.entries(files).forEach(([name, content]) => archive.append(content, { name }));
    await archive.finalize();
    return Buffer.concat(chunks);
};
const tgz = async entries => {
    const pack = tar.pack();
    entries.forEach(([header, content]) => pack.entry(header, content));
    pack.finalize();
    const chunks = [];
    for await (const chunk of pack) chunks.push(chunk);
    return gzipSync(Buffer.concat(chunks));
};
const install = async (address, roots = ['']) => {
    const { token, error, needsPermission } = await ask('find', { address });
    expect(error).toBeUndefined();
    if (needsPermission) {
        expect((await ask('install', { token, roots })).error).toContain('has to allow');
    }
    // The user is the one who says yes, see skills-panel.js
    return (await ask('install', { token, roots, isAllowed: needsPermission })).ids;
};
const getSkills = async () => (await ask('list')).skills.filter(skill => skill.kind !== 'extension');

beforeAll(async () => {
    const server = express();
    server.use(express.json());
    server.use(multer({ dest: newFolder() }).single('avatar'));
    server.use((request, _response, next) => {
        request.user = /** @type {any} */ ({ profile: { handle: 'someone', admin }, directories: getDirectories() });
        next();
    });
    server.use(router);
    api = http.createServer(server);
    base = await new Promise(resolve => api.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${api.address().port}`)));
});

beforeEach(() => {
    // As in the folder of SillyTavern, whose package.json makes every .js file below it an ES module
    const server = newFolder();
    write(server, { 'package.json': '{"type": "module"}' });
    root = path.join(server, 'data');
    global.DATA_ROOT = root;
    Object.values(getDirectories()).forEach(folder => fs.mkdirSync(folder, { recursive: true }));
    admin = true;
    web.clear();
    requested.length = agents.length = 0;
});

afterAll(async () => {
    await new Promise(resolve => api.close(resolve));
    folders.forEach(folder => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
});

describe('Skills in the folder of the user', () => {
    test('are listed, also when their description has a colon', async () => {
        write(root, { 'skills/tides/SKILL.md': '---\nname: tides\ndescription: Use when: the user asks about water\nlicense: MIT\nallowed-tools: Bash Read\n---\nLook at the moon.', 'skills/tides/references/moon.md': 'Round.', 'skills/notes/readme.md': 'No skill.' });
        expect(await getSkills()).toEqual([expect.objectContaining({
            id: 'tides', kind: 'own', name: 'tides', description: 'Use when: the user asks about water', license: 'MIT', allowedTools: 'Bash Read', problems: [],
            files: [{ path: 'references/moon.md', size: 6 }, { path: 'SKILL.md', size: expect.any(Number) }],
        })]);
        expect(await ask('load', { id: 'tides' })).toMatchObject({ name: 'tides', instructions: 'Look at the moon.' });
    });

    test.each([
        ['no description', '---\nname: a\n---\nText', /no description/],
        ['no first lines', 'Text', /does not start with/],
        ['broken first lines', '---\nname: [a\n---\nText', /not valid/],
    ])('are shown with the problem when they have %s', async (_, content, message) => {
        write(root, { 'skills/broken/SKILL.md': content });
        const [skill] = await getSkills();
        expect(skill.error).toMatch(message);
        expect((await ask('load', { id: 'broken' })).status).toBe(400);
    });

    test('give their files page by page, but nothing outside of their folder', async () => {
        const text = 'Line of the book.\n'.repeat(2000);
        write(root, { 'skills/books/SKILL.md': getSkill('books'), 'skills/books/book.txt': text, 'skills/books/data.bin': Buffer.from([1, 0, 2]), 'secrets.json': '{}' });
        let all = '';
        for (let next = 0; next !== null;) {
            const page = await ask('read', { id: 'books', path: 'book.txt', start: next });
            all += page.text;
            next = page.next;
        }
        expect(all).toBe(text);
        expect(await ask('read', { id: 'books', path: 'data.bin' })).toMatchObject({ kind: 'binary', size: 3 });
        for (const name of ['../../secrets.json', path.join(root, 'secrets.json'), 'missing.txt', '', '.']) {
            expect((await ask('read', { id: 'books', path: name })).error).toMatch(/There is no file/);
        }
    });

    test('do not follow links out of their folder', async () => {
        write(root, { 'skills/linked/SKILL.md': getSkill('linked'), 'private/secret.txt': 'secret' });
        fs.symlinkSync(path.join(root, 'private'), path.join(root, 'skills/linked/out'), 'junction');
        expect((await ask('read', { id: 'linked', path: 'out/secret.txt' })).error).toMatch(/There is no file/);
    });

    test('change their revision with their files', async () => {
        write(root, { 'skills/tides/SKILL.md': getSkill('tides') });
        const [{ revision }] = await getSkills();
        expect((await getSkills())[0].revision).toBe(revision);
        // The same content again is no change, for example after an update that only touched another skill
        fs.rmSync(path.join(root, 'skills/tides/SKILL.md'));
        write(root, { 'skills/tides/SKILL.md': getSkill('tides') });
        expect((await getSkills())[0].revision).toBe(revision);

        write(root, { 'skills/tides/node_modules/boat/index.js': 'one' });
        const [{ revision: withModule, files }] = await getSkills();
        expect(withModule).not.toBe(revision);
        expect(files).toHaveLength(1);
        write(root, { 'skills/tides/SKILL.md': getSkill('tides', 'Do it bad!') });
        expect((await getSkills())[0].revision).not.toBe(withModule);

        admin = false;
        expect((await getSkills())[0].revision).toBe('');
    });
});

describe('Skills written in SillyTavern', () => {
    const skill = { name: 'Campaign Journal', description: 'Writes a journal: use it for a recap.', instructions: 'Write in the past tense.' };

    test('get a folder with a valid name', async () => {
        const { id } = await ask('write', skill);
        expect(id).toBe('campaign-journal');
        expect(await getSkills()).toEqual([expect.objectContaining({ id, name: id, description: skill.description, problems: [] })]);
        expect((await ask('load', { id })).instructions).toBe(skill.instructions);
        expect((await ask('write', { ...skill, name: 'campaign journal' })).error).toContain('already exists');
    });

    test('can be changed, and keep what the form does not show', async () => {
        write(path.join(root, 'skills'), { 'tides/SKILL.md': '---\n# Mine\nname: Tides 2\ndescription: Old.\nlicense: MIT\n---\n\nOld.', 'tides/moon.md': 'Round.' });
        expect((await ask('write', { ...skill, id: 'tides', name: 'Tides 2' })).id).toBe('tides');
        expect(fs.readFileSync(path.join(root, 'skills/tides/SKILL.md'), 'utf8')).toBe('---\n# Mine\nname: Tides 2\ndescription: "Writes a journal: use it for a recap."\nlicense: MIT\n---\n\nWrite in the past tense.\n');
        expect((await getSkills())[0].files.map(file => file.path)).toEqual(['moon.md', 'SKILL.md']);
    });

    test.each([
        ['a usable name', { name: '../..' }],
        ['a description', { description: ' ' }],
        ['a short description', { description: 'x'.repeat(1025) }],
        ['instructions', { instructions: '' }],
    ])('need %s', async (_, changes) => {
        expect((await ask('write', { ...skill, ...changes })).status).toBe(400);
        expect(await getSkills()).toEqual([]);
    });

    test('cannot replace the files of others', async () => {
        web.set('https://example.com/SKILL.md', getSkill('tides'));
        const [id] = await install('https://example.com/SKILL.md');
        const folder = newFolder();
        write(folder, { 'SKILL.md': getSkill('linked') });
        const [linked] = await install(folder);
        for (const other of [id, linked]) {
            expect((await ask('write', { ...skill, id: other })).error).toContain('Only skills created in SillyTavern');
        }
        expect((await ask('write', { ...skill, id: '../tides' })).status).toBe(400);
    });
});

describe('Skills from the web', () => {
    const commit = 'a'.repeat(40);

    test('come from a folder of a GitHub repository, at one commit', async () => {
        web.set(`${GITHUB}feature%2Ftides`, commit);
        web.set(`https://codeload.github.com/harbour/skills/zip/${commit}`, await zip({
            'skills-a/README.md': 'Hi', 'skills-a/skills/tides/SKILL.md': getSkill('tides'), 'skills-a/skills/tides/scripts/run.py': 'print(1)', 'skills-a/skills/maps/SKILL.md': getSkill('maps'), 'skills-a/other/SKILL.md': getSkill('other'),
        }));
        const { token, skills } = await ask('find', { address: 'https://github.com/harbour/skills/tree/feature/tides/skills' });
        expect(skills).toEqual([expect.objectContaining({ root: 'skills/maps', name: 'maps', files: 1 }), expect.objectContaining({ root: 'skills/tides', name: 'tides', files: 2 })]);
        expect(await getSkills()).toEqual([]);

        expect((await ask('install', { token, roots: ['skills/tides'], isAllowed: true })).ids).toEqual(['tides']);
        expect(await getSkills()).toEqual([expect.objectContaining({ id: 'tides', source: expect.objectContaining({ version: commit, root: 'skills/tides' }), files: [expect.objectContaining({ path: 'scripts/run.py' }), expect.objectContaining({ path: 'SKILL.md' })] })]);
        expect((await ask('install', { token, roots: ['skills/maps'], isAllowed: true })).status).toBe(400);
    });

    test('can be updated, and go back', async () => {
        const next = 'b'.repeat(40);
        web.set(`${GITHUB}HEAD`, commit);
        web.set(`https://codeload.github.com/harbour/skills/zip/${commit}`, await zip({ 'x/SKILL.md': getSkill('tides', 'Old.') }));
        web.set(`https://codeload.github.com/harbour/skills/zip/${next}`, await zip({ 'x/SKILL.md': getSkill('tides', 'New.') }));
        const [id] = await install('https://github.com/harbour/skills');
        expect(await ask('update', { id })).toMatchObject({ isUpdated: false });

        web.set(`${GITHUB}HEAD`, next);
        expect(await ask('update', { id })).toMatchObject({ isUpdated: true });
        expect((await ask('load', { id })).instructions).toBe('New.');
        await ask('restore', { id });
        expect((await ask('load', { id })).instructions).toBe('Old.');
        expect(await ask('update', { id })).toMatchObject({ isUpdated: true });

        // A failed update keeps what works
        web.set(`${GITHUB}HEAD`, 'c'.repeat(40));
        expect((await ask('update', { id })).status).toBe(400);
        web.set(`https://codeload.github.com/harbour/skills/zip/${'c'.repeat(40)}`, await zip({ 'x/README.md': 'Moved' }));
        expect((await ask('update', { id })).error).toMatch(/no longer exists at its source/);
        expect((await ask('load', { id })).instructions).toBe('New.');
    });

    test('come from the index of a website, if the files are what it announced', async () => {
        const archive = await tgz([[{ name: 'SKILL.md' }, getSkill('maps')], [{ name: 'assets/map.txt' }, 'North']]);
        const single = Buffer.from(getSkill('tides'));
        const getDigest = data => `sha256:${createHash('sha256').update(data).digest('hex')}`;
        web.set('https://harbour.example/.well-known/agent-skills/index.json', JSON.stringify({
            $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
            skills: [
                { name: 'maps', type: 'archive', url: 'maps.tar.gz', digest: getDigest(archive) },
                { name: 'tides', type: 'skill-md', url: 'https://cdn.example/tides.md', digest: getDigest(single) },
                { name: 'fake', type: 'skill-md', url: 'https://cdn.example/tides.md', digest: getDigest('something else') },
            ],
        }));
        web.set('https://harbour.example/.well-known/agent-skills/maps.tar.gz', archive);
        web.set('https://cdn.example/tides.md', single);
        const { skills, note } = await ask('find', { address: 'https://harbour.example' });
        expect(skills.map(skill => [skill.name, skill.files])).toEqual([['maps', 2], ['tides', 1]]);
        expect(note).toMatch(/fake: .*does not match/);
    });

    test.each(['..\\..\\outside.txt', '../../outside.txt', 'C:outside.txt', '/outside.txt', '\\outside.txt', 'scripts/../../outside.txt'])('of an index are left out if a file is named %s', async file => {
        web.set('https://harbour.example/.well-known/agent-skills/index.json', JSON.stringify({ skills: [{ name: 'tides', files: ['SKILL.md'] }, { name: 'maps', files: ['SKILL.md', file] }] }));
        web.set('https://harbour.example/.well-known/agent-skills/tides/SKILL.md', getSkill('tides'));
        web.set('https://harbour.example/.well-known/agent-skills/maps/SKILL.md', getSkill('maps'));
        const { skills, note } = await ask('find', { address: 'https://harbour.example' });
        expect(skills.map(skill => skill.name)).toEqual(['tides']);
        expect(note).toMatch(/^maps: .*not allowed/);
        expect(requested.filter(url => url.includes('outside'))).toEqual([]);
    });

    test('cannot make SillyTavern load from the private network', async () => {
        web.set('https://harbour.example/.well-known/agent-skills/index.json', JSON.stringify({ skills: [{ name: 'tides', files: ['SKILL.md'] }] }));
        await ask('find', { address: 'https://harbour.example/' });
        expect(agents).not.toEqual([]);
        expect(agents.map(select => select(new URL('http://192.168.1.1/')))).toEqual(agents.map(() => getUntrustedRequestAgent()));
        expect(getUntrustedRequestAgent()).toBeDefined();
    });

    test('say that files can be missing when the address is only a SKILL.md', async () => {
        web.set('https://harbour.example/tides/SKILL.md', getSkill('tides'));
        expect((await ask('find', { address: 'https://harbour.example/tides/SKILL.md' })).note).toMatch(/they are missing/);
    });

    test.each([
        ['file:///etc/passwd', /web address/],
        ['harbour', /web address/],
        ['https://name:password@harbour.example/a.zip', /password/],
        ['https://harbour.example/page.html', /nothing at this address/],
    ])('are not loaded from %s', async (address, message) => {
        expect((await ask('find', { address })).error).toMatch(message);
        expect(requested.filter(url => !url.startsWith('https://harbour.example/'))).toEqual([]);
    });

    test('of the same name get a folder of their own', async () => {
        web.set('https://harbour.example/a.zip', await zip({ 'SKILL.md': getSkill('tides', 'One.') }));
        expect(await install('https://harbour.example/a.zip')).toEqual(['tides']);
        expect(await install('https://harbour.example/a.zip')).toEqual(['tides-2']);
        await ask('remove', { id: 'tides' });
        expect((await getSkills()).map(skill => skill.id)).toEqual(['tides-2']);
        expect(fs.existsSync(path.join(root, 'skills/tides'))).toBe(false);
    });
});

describe('Packages', () => {
    test('are never saved outside of their folder', async () => {
        const files = new Map(Object.entries({ 'SKILL.md': getSkill('tides'), '../../../outside.txt': 'x' }).map(([name, text]) => [name, Buffer.from(text)]));
        expect(() => new SkillStore(getDirectories()).install(files, [''], { url: '', version: '' })).toThrow(/not allowed/);
        expect(fs.existsSync(path.join(root, 'outside.txt'))).toBe(false);
        expect(await getSkills()).toEqual([]);
    });

    test('can be uploaded', async () => {
        const body = new FormData();
        body.append('avatar', new Blob([await zip({ 'tides/SKILL.md': getSkill('tides') })]), 'tides.skill');
        const { token, skills } = await ask('find', {}, { body, headers: {} });
        expect(skills).toEqual([expect.objectContaining({ root: 'tides', name: 'tides' })]);
        await ask('install', { token, roots: ['tides'], isAllowed: true });
        expect((await getSkills())[0].source.url).toBe('');
    });

    test.each([
        ['leave the folder', { name: '../evil.txt' }],
        ['have an absolute path', { name: '/evil.txt' }],
        ['name a drive', { name: 'C:/evil.txt' }],
        ['hide in another file', { name: 'a.txt:evil' }],
    ])('cannot have files that %s', async (_, header) => {
        web.set('https://harbour.example/a.tar.gz', await tgz([[{ name: 'SKILL.md' }, getSkill('evil')], [header, 'evil']]));
        expect((await ask('find', { address: 'https://harbour.example/a.tar.gz' })).error).toMatch(/not allowed/);
    });

    test('come without their links', async () => {
        web.set('https://harbour.example/a.tar.gz', await tgz([[{ name: 'SKILL.md' }, getSkill('tides')], [{ name: 'out', type: 'symlink', linkname: '/etc/passwd' }]]));
        await install('https://harbour.example/a.tar.gz');
        expect((await getSkills())[0].files.map(file => file.path)).toEqual(['SKILL.md']);
    });

    test('that are broken or too large are not used', async () => {
        web.set('https://harbour.example/a.zip', Buffer.from('PK nothing'));
        expect((await ask('find', { address: 'https://harbour.example/a.zip' })).error).toMatch(/cannot be read/);
        web.set('https://harbour.example/b.tar.gz', await tgz([[{ name: 'SKILL.md' }, getSkill('big')], [{ name: 'big.txt' }, Buffer.alloc(201 * 1024 * 1024)]]));
        expect((await ask('find', { address: 'https://harbour.example/b.tar.gz' })).error).toMatch(/too large/);
    });
});

describe('Skills in other folders', () => {
    test('are used where they are, and stay there when they are removed', async () => {
        const folder = newFolder();
        write(folder, { 'one/SKILL.md': getSkill('one'), 'two/SKILL.md': getSkill('two') });
        const [id] = await install(folder, ['two']);
        write(folder, { 'two/SKILL.md': getSkill('two', 'Changed.') });
        expect((await ask('load', { id })).instructions).toBe('Changed.');
        await ask('remove', { id });
        expect(await getSkills()).toEqual([]);
        expect(fs.existsSync(path.join(folder, 'two/SKILL.md'))).toBe(true);
    });

    test('are only for admins', async () => {
        const folder = newFolder();
        write(folder, { 'SKILL.md': getSkill('one') });
        admin = false;
        expect((await ask('find', { address: folder })).error).toMatch(/admin/);
    });

    test('can belong to an extension', async () => {
        write(root, { 'extensions/Harbour/manifest.json': JSON.stringify({ display_name: 'Harbour', skills: ['skills/tides', '../../secrets'] }), 'extensions/Harbour/skills/tides/SKILL.md': getSkill('tides'), 'secrets/SKILL.md': getSkill('secrets') });
        const skills = (await ask('list')).skills.filter(skill => skill.extension === 'third-party/Harbour');
        expect(skills).toEqual([expect.objectContaining({ name: 'tides', kind: 'extension' })]);
        expect((await ask('remove', { id: skills[0].id })).error).toMatch(/belongs to an extension/);
    });
});

describe('Scripts of a skill', () => {
    const run = async (details, options) => ask('run', { id: 'tides', revision: (await getSkills()).find(skill => skill.id === 'tides').revision, workspace: WORKSPACE, args: [], ...details }, options);
    beforeEach(() => write(root, {
        'skills/tides/SKILL.md': getSkill('tides'),
        'skills/tides/template.txt': 'Tide: ',
        'skills/tides/scripts/make.mjs': `import fs from 'node:fs';
            const [template, input, output] = process.argv.slice(2);
            fs.writeFileSync(output, fs.readFileSync(template, 'utf8') + fs.readFileSync(input, 'utf8'));
            fs.writeFileSync('chart.png', 'image');
            console.log('done', process.env.ST_TEST_UNRELATED ?? 'nothing known');`,
        'skills/tides/scripts/fail.js': 'console.error("no water"); process.exit(3);',
        'skills/tides/scripts/wait.js': 'require("fs").writeFileSync("started", ""); setTimeout(() => require("fs").writeFileSync("finished", ""), 3000);',
        'skills/tides/scripts/old.pl': 'print 1',
        'user/files/123.txt': 'high',
    }));

    test('get the files of the user and return new ones', async () => {
        const result = await run({ script: 'scripts/make.mjs', args: ['{skill}/template.txt', 'input/water.txt', 'out/tide #1.txt'], files: { 'out/keep.txt': '' }, attachments: [{ name: 'water.txt', url: '/user/files/123.txt' }, { name: 'secret.txt', url: '/user/files/../../secrets.json' }] });
        expect(result).toMatchObject({ exitCode: 0, output: 'done nothing known\n', errors: '', skipped: [] });
        expect(result.created.map(file => [file.name, file.isImage])).toEqual([['chart.png', true], ['out/tide #1.txt', false]]);
        expect(result.created[0].url).toMatch(/^\/user\/images\/skills\/.+\.png$/);
        expect(fs.readFileSync(path.join(root, result.created[1].url), 'utf8')).toBe('Tide: high');
        expect(fs.existsSync(path.join(root, '_cache/skills/someone', WORKSPACE, 'input/secret.txt'))).toBe(false);
    });

    test('get the files that the chat has now, and not those of an earlier run', async () => {
        write(root, { 'user/files/456.txt': 'low' });
        const code = { script: 'read.js', isOwnCode: true, files: { 'read.js': 'const fs = require("fs"); console.log(fs.existsSync("input") ? fs.readdirSync("input").map(name => `${name}: ${fs.readFileSync(`input/${name}`)}`).join() : "nothing")' } };
        const water = { name: 'water.txt', url: '/user/files/123.txt' };
        const replaced = { name: 'water.txt', url: '/user/files/456.txt' };
        expect((await run({ ...code, attachments: [water] })).output).toBe('water.txt: high\n');
        expect((await run({ ...code, attachments: [replaced] })).output).toBe('water.txt: low\n');
        expect((await run({ ...code, attachments: [] })).output).toBe('nothing\n');
        expect((await run({ ...code, attachments: [water, replaced] })).error).toMatch(/Two files/);
    });

    test('can be written by the model', async () => {
        const result = await run({ script: 'count.js', isOwnCode: true, files: { 'count.js': 'console.log(require("fs").readFileSync("a.txt", "utf8").length)', 'a.txt': 'four' } });
        expect(result).toMatchObject({ exitCode: 0, output: '4\n', created: [] });
        expect((await run({ script: 'count.js' })).error).toMatch(/There is no file/);
        expect((await run({ script: 'a.js', isOwnCode: true, files: { '../a.js': '' } })).error).toMatch(/not allowed/);
    });

    test('can be shown to the user when the model wrote them earlier', async () => {
        await run({ script: 'count.js', isOwnCode: true, files: { 'count.js': 'console.log(1)' } });
        expect((await ask('own-script', { workspace: WORKSPACE, script: 'count.js' })).text).toBe('console.log(1)');
        expect((await ask('own-script', { workspace: WORKSPACE, script: '../../../../secrets.json' })).error).toMatch(/There is no file|not allowed/);
        admin = false;
        expect((await ask('own-script', { workspace: WORKSPACE, script: 'count.js' })).error).toMatch(/admin/);
    });

    test('do not run when their skill changed after the user allowed it', async () => {
        const [{ revision }] = await getSkills();
        write(root, { 'skills/tides/scripts/fail.js': 'require("fs").writeFileSync("changed.txt", "")' });
        expect((await run({ revision, script: 'scripts/fail.js' })).error).toMatch(/changed in the meantime/);
        expect(fs.existsSync(path.join(root, '_cache/skills/someone', WORKSPACE, 'changed.txt'))).toBe(false);
    });

    test('tell what went wrong', async () => {
        expect(await run({ script: 'scripts/fail.js' })).toMatchObject({ exitCode: 3, errors: 'no water\n' });
        expect((await run({ script: 'scripts/old.pl' })).error).toMatch(/cannot run/);
    });

    test('stop when the user stops the reply', async () => {
        const controller = new AbortController();
        const result = run({ script: 'scripts/wait.js' }, { signal: controller.signal });
        const folder = path.join(root, '_cache/skills/someone', WORKSPACE);
        for (let i = 0; i < 200 && !fs.existsSync(path.join(folder, 'started')); i++) await new Promise(resolve => setTimeout(resolve, 50));
        controller.abort();
        await expect(result).rejects.toThrow();
        await new Promise(resolve => setTimeout(resolve, 4000));
        expect(fs.existsSync(path.join(folder, 'finished'))).toBe(false);
    }, 20 * 1000);

    test('are only for admins', async () => {
        admin = false;
        expect((await run({ script: 'scripts/fail.js' })).error).toMatch(/admin/);
    });
});
