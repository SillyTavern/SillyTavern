---
name: st-testing
description: Write, run or fix automated tests for SillyTavern, with Jest unit tests and Playwright browser tests. Use when adding a regression test, choosing the kind of test, or starting a safe test server. Not needed for changes to text or documentation only.
---

# Testing SillyTavern

Tests live in `tests/` with their own `package.json` and ESLint configuration.

| | Unit test | Browser test |
| --- | --- | --- |
| File | `tests/<topic>.test.js` | `tests/frontend/<Topic>.e2e.js` |
| Runs with | Jest, in Node.js, as ES modules | Playwright, against a running server |
| Use for | Server code, and frontend modules that do not need the page | Anything that needs `script.js`, the DOM or app state |
| Runs on pull requests | Yes | No, only locally |

## Run unit tests

From the repository root:

```sh
npm ci
npm ci --prefix tests
npm run test:unit --prefix tests
npm run test:unit --prefix tests -- settings-restore
npm run lint --prefix tests
```

The fourth line runs only the files whose name matches.

## Run browser tests

**Never run browser tests against someone's real data**, even if the person works with you on their own SillyTavern. Tests create, change and delete things.

Start the server from a fresh clone or a new `git worktree`, not from the folder of someone's own SillyTavern. On start, the server moves files from older versions out of the checkout, even with a separate data folder. In one terminal:

```sh
mkdir test-results
node server.js --configPath ./test-results/config.yaml --dataRoot ./test-results/data --port 8011 --listen false --browserLaunchEnabled false
```

In another one, install the browser once and run the tests:

```sh
cd tests
npx playwright install chromium
ST_BASE_URL=http://127.0.0.1:8011 npx playwright test WorldInfo --workers=1
```

In PowerShell, set the address first: `$env:ST_BASE_URL = 'http://127.0.0.1:8011'`.

Use one or two workers. The app is heavy to load, and too many at once cause timeouts that look like failures. Stop the server when you are done.

## Write a test

A test should fail without your change. Check this by running it against the old code.

- Test what a user or a caller sees: the returned value, the saved file, the text on the page. Do not test how it is done inside.
- Do not replace the code you are testing with a mock. Mock only the outside: the network, the clock, the disk when needed.
- A server route can be tested without starting the server: take the handler out of the router and call it with a fake request and response. `tests/settings-restore.test.js` shows how. `tests/util/` has a mock server for provider requests.
- Use a temporary folder for files, and remove it afterwards.
- Do not wait for real time. Use fake timers, or wait for the condition.
- If a function cannot be tested because it sits inside a huge file, moving a pure part into its own module can be fine, if the move stays small. `tests/world-info-character-filter.test.js` tests such a module.

Browser tests import the app's own modules inside the page:

```js
import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('substitutes the user name', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { substituteParams } = await import('./script.js');
        return substituteParams('Hello {{user}}', { name1Override: 'Alice' });
    });
    expect(result).toBe('Hello Alice');
});
```

The helper file really is spelled `frontent-test-utils.js`.

## How much is enough

- A bug fix gets one test for the bug, where practical.
- Parsers, macros, converters, imports and saved data deserve tests for edge cases and old formats.
- A change in styling or a label does not need one.
- Do not add tests for the sake of the number, and do not rework the test setup on the side.

Tests of any kind do not count towards the size limit of a pull request.

## Report

Say which commands you ran and what came out. If browser tests were not run, or something failed before your change as well, write that down.
