import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Regex capture groups', () => {
    test.beforeEach(testSetup.awaitST);

    const run = (page, script, text) => page.evaluate(async ([script, text]) => {
        const { runRegexScript } = await import('./scripts/extensions/regex/engine.js');
        return runRegexScript({ trimStrings: [], disabled: false, substituteRegex: 0, ...script }, text);
    }, [script, text]);

    test('a group that the regex does not have is replaced with nothing', async ({ page }) => {
        expect(await run(page, { findRegex: '/b/', replaceString: '[$1|$2|$0]' }, 'abc')).toBe('a[||b]c');
        expect(await run(page, { findRegex: '/(?<first>b)(c)/', replaceString: '$<first>$2$3$4' }, 'abcd')).toBe('abcd');
    });

    test('a group that the regex does not have works together with trim strings', async ({ page }) => {
        expect(await run(page, { findRegex: '/(b)/', replaceString: '[$1$2]', trimStrings: ['x'] }, 'abc')).toBe('a[b]c');
    });

    test('groups that the regex has keep working', async ({ page }) => {
        expect(await run(page, { findRegex: '/b(c)?/g', replaceString: '[{{match}}$1]' }, 'abcab')).toBe('a[bcc]a[b]');
        expect(await run(page, { findRegex: '/(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)/', replaceString: '$10$1' }, 'abcdefghij')).toBe('ja');
    });
});
