import { t } from '../i18n.js';

let pageVersion;
let notified = false;

/**
 * @param {Response} response Server response
 * @returns {{pkgVersion: string, revision?: string} | null} Version at server startup
 */
function readServerVersion(response) {
    const value = response.headers.get('X-ST-Server-Version');
    const match = value?.match(/^(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)(?:\/([a-f\d]{7,64}))?$/i);
    return match ? { pkgVersion: match[1], revision: match[2]?.toLowerCase() } : null;
}

/**
 * Never substitute the live checkout revision from the JSON body.
 * @param {Response} response Initial /version response
 */
export function setPageVersion(response) {
    if (response.status === 200 && !response.redirected) {
        pageVersion = readServerVersion(response);
    }
}

/**
 * A different server build is advisory. Never turn a successful ping into a
 * failed generation or ask the browser to navigate away from unsaved work.
 * @param {Response} response Response from the existing ping or session extension
 */
export function checkServerVersion(response) {
    if (!pageVersion || response.status !== 204 || response.redirected) {
        return;
    }

    try {
        const current = readServerVersion(response);
        if (!current) {
            return;
        }

        const original = pageVersion.revision;
        const { pkgVersion, revision } = current;
        if (pkgVersion === pageVersion.pkgVersion && original && !revision) {
            return;
        }
        // Git may abbreviate the same commit to different lengths in two clones.
        const changed = pkgVersion !== pageVersion.pkgVersion
            || (original && revision && !original.startsWith(revision) && !revision.startsWith(original));

        const notice = document.getElementById('server_version_notice');
        if (notice) {
            notice.hidden = !changed;
        }
        if (changed && !notified) {
            notified = true;
            toastr.info(t`Finish active requests and save edits before reloading.`, t`Server version changed`);
        }
    } catch (error) {
        console.warn('Could not display server version notice', error);
    }
}
