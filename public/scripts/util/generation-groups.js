const queues = new Map();
const groups = ['A', 'B', 'C', 'D'];

export function getGenerationGroup(settings, provider) {
    const group = settings.generation_groups?.[provider];
    return groups.includes(group) ? group : '';
}

export function bindGenerationGroup(select, settings, provider, save) {
    select.val(getGenerationGroup(settings, provider)).off('change.generationGroup').on('change.generationGroup', () => {
        const group = select.val();
        const assignments = { ...settings.generation_groups };
        if (groups.includes(group)) {
            assignments[provider] = group;
        } else {
            delete assignments[provider];
        }
        settings.generation_groups = assignments;
        save();
    });
}

export function acquireGenerationGroup(group, signal = undefined) {
    return new Promise((resolve, reject) => {
        const state = signal?.signal ?? signal;
        if (state?.aborted) {
            reject(state.reason);
            return;
        }
        const queue = queues.get(group) ?? new Set();
        queues.set(group, queue);

        function cancel() {
            queue.delete(start);
            reject(state.reason);
        }

        function start() {
            signal?.removeEventListener('abort', cancel);
            resolve(() => {
                if (!queue.delete(start)) {
                    return;
                }
                if (queue.size) {
                    queue.values().next().value();
                } else {
                    queues.delete(group);
                }
            });
        }

        queue.add(start);
        if (queue.size === 1) {
            start();
        } else {
            signal?.addEventListener('abort', cancel, { once: true });
        }
    });
}

export async function runInGenerationGroup(group, signal, generate) {
    const release = await acquireGenerationGroup(group, signal);

    async function run() {
        try {
            signal.throwIfAborted();
            return await generate();
        } finally {
            release();
        }
    }

    let cancel;
    const stopped = new Promise((_, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
    });

    try {
        return await Promise.race([run(), stopped]);
    } finally {
        signal.removeEventListener('abort', cancel);
    }
}
