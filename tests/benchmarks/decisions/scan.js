import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { summarizeTimes } from './metrics.js';

const HELP = `Measures the World Info scan of a running SillyTavern in a browser. Start it with test data, never with your own.
The decision server is replaced by an immediate answer, so the numbers show the time of SillyTavern itself.

  node scan.js --url http://127.0.0.1:8000

Options
  --url                  Address of the running SillyTavern
  --entries              Numbers of entries, with commas. Default: 100,1000,5000,10000
  --shares               Percent of the entries that have a condition, with commas. Default: 0,5,25,100
  --runs                 Scans of each kind. Default: 10
  --world-info-file      Use this version of world-info.js, to compare with an older one. Only with --shares 0.
  --out                  File for the result as JSON`;

const { values: options } = parseArgs({
    options: {
        help: { type: 'boolean', default: false },
        url: { type: 'string' },
        entries: { type: 'string', default: '100,1000,5000,10000' },
        shares: { type: 'string', default: '0,5,25,100' },
        runs: { type: 'string', default: '10' },
        'world-info-file': { type: 'string' },
        out: { type: 'string' },
    },
});

/**
 * Runs in the page.
 * @param {{count: number, share: number, runs: number}} params Size
 * @returns {Promise<{times: number[], activated: number, report: any}>} Measurements
 */
async function measure({ count, share, runs }) {
    const { eventSource, event_types } = await import('/scripts/events.js');
    const { checkWorldInfo, newWorldInfoEntryTemplate, updateWorldInfoSettings } = await import('/scripts/world-info.js');
    updateWorldInfoSettings({ world_info_depth: 10, world_info_recursive: false, world_info_min_activations: 0 });
    const chat = Array.from({ length: 10 }, (_, index) => `Speaker: message ${index}. ${'The road to the old mill was longer than anyone remembered. '.repeat(8)}`);
    const createEntries = () => Array.from({ length: count }, (_, uid) => ({
        ...structuredClone(newWorldInfoEntryTemplate),
        world: 'Benchmark',
        uid,
        key: [`keyword${uid}`, `other${uid}`],
        content: 'Short content.',
        ...(uid * share % 100 < share ? { decisionMode: 'decision', decisionCondition: `The party has entered place #${uid}, and is not only talking about it.` } : {}),
    }));
    const times = [];
    let activated = 0;
    // The first scan is not measured, it compiles the code.
    for (let run = 0; run <= runs; run++) {
        const entries = createEntries();
        eventSource.once(event_types.WORLDINFO_ENTRIES_LOADED, ({ globalLore }) => globalLore.push(...entries));
        const startedAt = performance.now();
        const result = await checkWorldInfo(chat, 100000, false);
        if (run) times.push(performance.now() - startedAt);
        activated = result.allActivatedEntries.size;
    }
    const report = share ? SillyTavern.getContext().decisions.getWorldInfoReport() : null;
    return { times, activated, report: report && { ...report, entries: undefined } };
}

async function main() {
    if (options.help || !options.url) return console.log(HELP);
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        if (options['world-info-file']) {
            const body = await readFile(options['world-info-file'], 'utf8');
            await page.route('**/scripts/world-info.js', route => route.fulfill({ contentType: 'text/javascript', body }));
        }
        await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
        await page.route('**/api/provider-request/send', async route => {
            const { body } = route.request().postDataJSON();
            const answers = Object.fromEntries(Object.entries(body.questions).map(([name, x]) => [name, { type: 'noul', noul: Number(x.instructions.match(/#(\d+)/)[1]) % 5 ? 0.04 : 0.93 }]));
            await route.fulfill({ headers: { 'X-Provider-Status': '200' }, json: { model: 'instant', answers } });
        });
        await page.goto(options.url);
        await page.waitForFunction('document.getElementById("preloader") === null', null, { timeout: 30000 });
        await page.evaluate(() => {
            const context = SillyTavern.getContext();
            const id = 'benchmark-decisions';
            context.extensionSettings.connectionManager.profiles.push({ id, name: id, kind: 'decision', protocol: 'systemone', url: 'https://decisions.example/v1/systemone', model: 'instant' });
            context.extensionSettings.decisionModels = { profileId: id };
            console.debug = () => { };
            console.log = () => { };
        });

        const toNumbers = text => text.split(',').map(Number);
        const rows = [];
        for (const count of toNumbers(options.entries)) {
            for (const share of toNumbers(options.shares)) {
                const { times, activated, report } = await page.evaluate(measure, { count, share, runs: Number(options.runs) });
                rows.push({ entries: count, 'condition %': share, conditions: report?.total ?? 0, requests: report?.requests ?? 0, met: report?.met ?? 0, unresolved: report?.unresolved ?? 0, activated, ...summarizeTimes(times) });
            }
        }
        console.table(rows);
        if (options.out) await writeFile(options.out, JSON.stringify({ time: new Date().toISOString(), browser: browser.version(), platform: process.platform, decisionServer: 'replaced by an immediate answer', rows }, null, 2));
    } finally {
        await browser.close();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
