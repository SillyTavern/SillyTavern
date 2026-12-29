import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';

test.describe('Collapsible <details> preservation during streaming updates', () => {
    test.beforeEach(testSetup.awaitST);

    test('preserves user-toggled <details> state and node identity across streaming frames and fade-in updates', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { morphMessageHtml } = await import('./scripts/util/message-dom-morph.js');
            const { applyStreamFadeIn } = await import('./scripts/util/stream-fadein.js');

            const container = document.createElement('div');
            container.className = 'mes_text';
            document.body.appendChild(container);

            try {
                // 1. User clicks a closed <details> open while unclosed streaming HTML arrives.
                morphMessageHtml(container, '<details><summary>Notes</summary><p>Part 1');
                const firstDetails = container.querySelector('details');
                firstDetails.querySelector('summary').click();

                morphMessageHtml(container, '<details><summary>Notes</summary><p>Part 1, Part 2</p></details><p>Prose</p>');
                const afterStream = {
                    sameNode: container.querySelector('details') === firstDetails,
                    open: container.querySelector('details').open,
                    text: container.querySelector('details').textContent,
                };

                // 2. Prepending a new <details> does not steal open state from the existing one.
                morphMessageHtml(
                    container,
                    '<details><summary>Preface</summary><p>New</p></details>'
                    + '<details><summary>Notes</summary><p>Part 1, Part 2, Part 3</p></details>',
                );
                const pair = Array.from(container.querySelectorAll('details'));
                const afterPrepend = {
                    prefaceOpen: pair[0].open,
                    notesSameNode: pair[1] === firstDetails,
                    notesOpen: pair[1].open,
                };

                // 3. Wrapping an open <details> in a new container keeps node identity and open state.
                morphMessageHtml(
                    container,
                    '<div class="wrapper"><details><summary>Notes</summary><p>Wrapped</p></details></div>',
                );
                const afterWrap = {
                    sameNode: container.querySelector('details') === firstDetails,
                    open: container.querySelector('details').open,
                };

                // 4. User-collapsed <details open> stays closed, while untouched blocks follow template changes.
                morphMessageHtml(container, '<details open><summary>Status</summary><p>HP 100</p></details>');
                const statusEl = container.querySelector('details');
                statusEl.querySelector('summary').click();
                morphMessageHtml(container, '<details open><summary>Status</summary><p>HP 90</p></details>');
                const statusCollapsed = statusEl.open;

                // 5. Stream fade-in mode preserves open state even while <summary> is still streaming.
                applyStreamFadeIn(container, '<details><summary>Inner</summary><p>Hello world</p></details>');
                const fadeDetails = container.querySelector('details');
                fadeDetails.querySelector('summary').click();
                applyStreamFadeIn(container, '<details><summary>Inner Thoughts</summary><p>Hello world again</p></details>');
                const afterFadeIn = {
                    sameNode: container.querySelector('details') === fadeDetails,
                    open: container.querySelector('details').open,
                    hasSegments: container.querySelectorAll('.text_segment').length > 0,
                };

                // 6. Unrelated replacement <details> does not inherit stale open state.
                morphMessageHtml(container, '<details><summary>Other Section</summary><p>Fresh</p></details>');
                const unrelatedOpen = container.querySelector('details').open;

                return { afterStream, afterPrepend, afterWrap, statusCollapsed, afterFadeIn, unrelatedOpen };
            } finally {
                container.remove();
            }
        });

        expect(result.afterStream.sameNode).toBe(true);
        expect(result.afterStream.open).toBe(true);
        expect(result.afterStream.text).toContain('Part 2');

        expect(result.afterPrepend).toEqual({
            prefaceOpen: false,
            notesSameNode: true,
            notesOpen: true,
        });

        expect(result.afterWrap).toEqual({
            sameNode: true,
            open: true,
        });

        expect(result.statusCollapsed).toBe(false);

        expect(result.afterFadeIn).toEqual({
            sameNode: true,
            open: true,
            hasSegments: true,
        });

        expect(result.unrelatedOpen).toBe(false);
    });
});
