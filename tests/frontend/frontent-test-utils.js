const baseURL = process.env.ST_BASE_URL || process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:8000';

export const testSetup = {
    /**
     * Navigates to the home page without waiting for SillyTavern to load.
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    goST: async ({ page }) => {
        await page.goto('/');
    },

    /**
     * Waits for SillyTavern to fully load by navigating to the home page and waiting for the preloader to disappear.
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    awaitST: async ({ page }) => {
        await page.goto('/');
        if (await testSetup.isLoginPage({ page })) {
            // eslint-disable-next-line playwright/no-networkidle
            await page.waitForLoadState('networkidle');
            // Try accounts from last to first: clicking a password-protected account stays on the login page
            const userSelects = page.locator('#userList .userSelect');
            const userCount = await userSelects.count();
            for (let i = userCount - 1; i >= 0; i--) {
                await userSelects.nth(i).click();
                const loggedIn = await page
                    .waitForURL(url => url.toString().startsWith(baseURL) && url.pathname !== '/login', { timeout: 3000 })
                    .then(() => true, () => false);
                if (loggedIn) {
                    break;
                }
            }
            if (await testSetup.isLoginPage({ page })) {
                throw new Error('Could not log into any account without a password.');
            }
        }
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
    },

    /**
     * Waits for SillyTavern to finish starting after the preloader disappeared.
     *
     * A fresh profile answers its onboarding before it loads characters and personas. Afterwards APP_READY is emitted,
     * which is also when the welcome screen adds its assistant greeting to the chat.
     *
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    awaitAppReady: async ({ page }) => {
        // The onboarding of a fresh profile opens right after the preloader disappeared, before anything else loads
        await page.waitForFunction(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            const onboardingShown = document.querySelector('dialog[open]')?.textContent.includes('Welcome to SillyTavern!');
            return onboardingShown || eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
        });
        const onboarding = page.getByRole('dialog').filter({ hasText: 'Welcome to SillyTavern!' });
        if (await onboarding.count()) {
            await onboarding.locator('.popup-button-ok').click();
        }
        // APP_READY is only recorded once every listener has returned, so the welcome screen is done as well
        await page.waitForFunction(() => {
            const { eventSource, eventTypes } = window.SillyTavern.getContext();
            return eventSource.autoFireLastArgs.has(eventTypes.APP_READY);
        });
    },

    /**
     * Checks if the current page is the login page by looking for a body element with the class 'login'.
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    isLoginPage: async ({ page }) => {
        return await page.locator('body.login').count() > 0;
    },
};
