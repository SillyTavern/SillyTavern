import { event_types, eventSource, getRequestHeaders, saveSettingsDebounced } from '../../../script.js';
import { ActionLoaderToastMode, loader } from '../../action-loader.js';
import { DECISION_PROTOCOLS, getProfileKind, PROFILE_KINDS } from '../../connection-profiles/model.js';
import { t } from '../../i18n.js';
import { POPUP_RESULT, Popup } from '../../popup.js';
import { delay, humanFileSize } from '../../utils.js';
import { getDecisionSettings } from './settings.js';

/**
 * The decision model that runs on the SillyTavern server. Nothing is downloaded until the user asks for it.
 *
 * @typedef {import('../../../../src/local-decision-model.js').LocalModelStatus & {canManage: boolean}} LocalModelStatus
 */

const POLL_INTERVAL = 1000;
const LOADING_TOAST_DELAY = 300;
const LOADING_POLL_INTERVAL = 500;
/** Memory that the model needs while it is loaded, at most. Measured with a full context. */
const REQUIRED_MEMORY = '2 GB';

/**
 * @param {any} profile Saved profile
 * @returns {boolean} Whether the local model answers it
 */
export const isLocalProfile = profile => !!profile && getProfileKind(profile) === PROFILE_KINDS.DECISION && profile.protocol === DECISION_PROTOCOLS.LOCAL;

/**
 * @param {string} route Name of the route
 * @param {object} [body] Request
 * @param {AbortSignal} [signal] Signal to cancel
 * @returns {Promise<Response>} Answer
 */
async function sendLocalRequest(route, body = {}, signal) {
    return await fetch(`/api/local-decisions/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body), signal });
}

let isWatchingLoad = false;
let refreshPanel = async () => { };

/**
 * Shows a toast while the server loads the model into memory. It does this on the first question, and again after a while without any.
 * @param {Promise<any>} answer Pending answer. If it is fast, nothing is shown.
 */
async function showLoading(answer) {
    if (isWatchingLoad) return;
    isWatchingLoad = true;
    /** @type {import('../../action-loader.js').ActionLoaderHandle|null} */
    let toast = null;
    try {
        const isAnswered = await Promise.race([answer.then(() => true, () => true), delay(LOADING_TOAST_DELAY).then(() => false)]);
        if (isAnswered) return;
        while ((await manage('status')).loading) {
            toast ??= loader.show({ blocking: false, toastMode: ActionLoaderToastMode.STATIC, title: t`Decision Models`, message: t`Loading local model...` });
            await delay(LOADING_POLL_INTERVAL);
        }
    } catch (error) {
        console.warn('Could not check if the local model is loading:', error);
    } finally {
        isWatchingLoad = false;
        if (toast) await Promise.all([toast.hide(), refreshPanel()]);
    }
}

/**
 * Asks the local model.
 * @param {object} body Request in the System One format
 * @param {AbortSignal} [signal] Signal to cancel
 * @returns {Promise<Response>} Answer
 */
export async function askLocalModel(body, signal) {
    const answer = sendLocalRequest('ask', { request: body, useGpu: getDecisionSettings().local.useGpu }, signal);
    void showLoading(answer);
    return await answer;
}

/**
 * @param {'status'|'install'|'remove'} route Name of the route
 * @returns {Promise<LocalModelStatus>} What is there afterwards
 * @throws {Error} Its message can be shown to the user
 */
async function manage(route) {
    const response = await sendLocalRequest(route);
    if (response.status === 403) throw new Error(t`Only admins can manage the local model.`);
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error ?? t`Could not load the state of the local model.`);
    return data;
}

export const getLocalModelStatus = async () => await manage('status');

/**
 * Downloads the model, and loads it. The first start with a GPU can take longer than a question may, so this does not wait for one.
 * @param {(status: LocalModelStatus) => void} [onProgress] Gets the status from time to time
 * @returns {Promise<LocalModelStatus>} What is there afterwards. Not installed if it was canceled.
 * @throws {Error} If it failed
 */
export async function downloadLocalModel(onProgress) {
    let status = await manage('install');
    while (status.progress) {
        onProgress?.(status);
        await delay(POLL_INTERVAL);
        status = await manage('status');
    }
    if (status.error) throw new Error(status.error);
    if (!status.installed) return status;
    const response = await askLocalModel({ model: status.model, state: 'Rain is falling.', questions: { rain: { type: 'noul', instructions: 'Is it raining?' } } });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? t`The local model failed. Check the server console for details.`);
    return await manage('status');
}

/**
 * @param {boolean} useGpu Whether the local model may use the GPU. Used from the next question on.
 */
export function setLocalModelGpu(useGpu) {
    getDecisionSettings().local.useGpu = useGpu;
    $('#decision_models_local_gpu').prop('checked', useGpu);
    saveSettingsDebounced();
}

/** @returns {Promise<LocalModelStatus>} What is there afterwards */
export const deleteLocalModel = async () => await manage('remove');

/**
 * @param {LocalModelStatus} status Status
 * @returns {string} Warning for a device with little memory, or an empty text
 */
export const getMemoryWarning = status => status.lowMemory
    ? t`The local model requires about ${REQUIRED_MEMORY} of memory. The server has ${humanFileSize(status.memory, true, 0)} in total and may become slow or unstable.`
    : '';

/**
 * Shows the state of the local model, with what can be done about it.
 * @param {HTMLElement} container Element to fill
 * @param {() => boolean} isSelected Whether the local model is selected. If it is not, it is only shown while it takes up space.
 * @returns {() => Promise<void>} Shows it again
 */
export function initLocalModelPanel(container, isSelected) {
    const part = name => /** @type {HTMLElement} */ (container.querySelector(`[data-field="${name}"]`));
    const [text, warning, download, cancel, remove] = ['text', 'warning', 'download', 'cancel', 'delete'].map(part);
    let isWatching = false;

    /** @param {LocalModelStatus} status */
    const show = status => {
        const { progress, installed, supported, canManage, diskSize } = status;
        const isUnused = !progress && !installed;
        container.style.display = isSelected() || progress || diskSize ? '' : 'none';
        const memoryWarning = supported ? getMemoryWarning(status) : '';
        const state = progress ? t`Downloading local model: ${Math.floor(100 * progress.done / progress.total)}%`
            : installed ? t`Local model: ${humanFileSize(diskSize, true, 0)} on disk.`
                : !supported ? t`The local model is not supported on this system.`
                    : t`Local model not downloaded.`;
        text.textContent = supported && !progress && !memoryWarning ? `${state} ${t`Requires about ${REQUIRED_MEMORY} of memory.`}` : state;
        warning.textContent = memoryWarning;
        part('gpu').style.display = supported && status.hasGpu && isSelected() ? '' : 'none';
        part('gpu-failed').style.display = status.gpuFailed && getDecisionSettings().local.useGpu ? '' : 'none';
        part('size').textContent = humanFileSize(status.downloadSize, true, 0);
        download.style.display = isUnused && supported && canManage && isSelected() ? '' : 'none';
        cancel.style.display = progress && canManage ? '' : 'none';
        // Also for files of an older version, which cannot be used anymore
        remove.style.display = !progress && diskSize && canManage ? '' : 'none';
    };

    /** @param {(onProgress: typeof show) => Promise<LocalModelStatus>} work */
    const run = async work => {
        try {
            show(await work(show));
        } catch (error) {
            toastr.error(error.message, t`Decision Models`);
            await refresh();
        }
    };
    const watch = async () => {
        if (isWatching) return;
        isWatching = true;
        await run(async onProgress => {
            const status = await downloadLocalModel(onProgress);
            if (status.installed) toastr.success(t`Local model downloaded.`, t`Decision Models`);
            return status;
        });
        isWatching = false;
    };
    const refresh = async () => {
        const status = await getLocalModelStatus().catch(() => null);
        if (!status) {
            container.style.display = 'none';
            return;
        }
        show(status);
    };
    refreshPanel = refresh;

    download.addEventListener('click', async () => {
        const status = await getLocalModelStatus().catch(() => null);
        const message = status ? getMemoryWarning(status) : '';
        if (message && await Popup.show.confirm(t`Download the local model?`, message) !== POPUP_RESULT.AFFIRMATIVE) return;
        await watch();
    });
    $('#decision_models_local_gpu').prop('checked', getDecisionSettings().local.useGpu).on('input', function () {
        setLocalModelGpu($(this).prop('checked'));
        void refresh();
    });
    cancel.addEventListener('click', () => run(deleteLocalModel));
    remove.addEventListener('click', async () => {
        if (await Popup.show.confirm(t`Delete the local model?`, t`Using it again requires a new download.`) !== POPUP_RESULT.AFFIRMATIVE) return;
        await run(deleteLocalModel);
    });
    for (const event of [event_types.DECISION_PROFILE_CHANGED, event_types.CONNECTION_PROFILE_UPDATED, event_types.CONNECTION_PROFILE_DELETED]) {
        eventSource.on(event, refresh);
    }
    void refresh().then(async () => {
        // Goes on showing a download that was started before the page was loaded
        if (cancel.style.display !== 'none' && container.style.display !== 'none') await watch();
    });
    return refresh;
}
