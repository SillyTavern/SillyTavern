import { createInterface } from 'node:readline';
import { once } from 'node:events';

const MODEL = 'xialong-v1';
const COMPLETIONS_URL = 'https://text.novelai.net/oa/v1/completions';

/** Translate the existing NovelAI request format without forwarding old-model token IDs or samplers. */
export function createXialongRequest(body) {
    const request = {
        model: MODEL,
        prompt: body.input,
        stream: true,
    };
    if (Number.isInteger(body.max_length) && body.max_length > 0) request.max_tokens = body.max_length;
    if (Number.isFinite(body.temperature) && body.temperature >= 0 && body.temperature <= 2) request.temperature = body.temperature;
    if (Number.isFinite(body.top_p) && body.top_p > 0 && body.top_p <= 1) request.top_p = body.top_p;
    if (Array.isArray(body.stop)) {
        const stop = [...new Set(body.stop.filter(s => typeof s === 'string' && s.trim()))].slice(0, 4);
        if (stop.length) request.stop = stop;
    }
    return request;
}

function getText(data) {
    if (data.error) {
        throw new Error(data.error?.message ?? 'NovelAI returned a completion error.');
    }
    return typeof data.choices?.[0]?.text === 'string' ? data.choices[0].text : '';
}

/** Accept the OpenAI-compatible SSE stream and a plain JSON completion. */
export async function* parseXialongResponse(response) {
    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
        const token = getText(await response.json());
        if (token) yield token;
        return;
    }
    const lines = createInterface({ input: response.body, crlfDelay: Infinity });
    let event = [];
    try {
        for await (const line of lines) {
            if (line.startsWith('data:')) {
                event.push(line.slice(5).trimStart());
            } else if (!line && event.length) {
                const data = event.join('\n');
                event = [];
                if (data.trim() === '[DONE]') return;
                const token = getText(JSON.parse(data));
                if (token) yield token;
            }
        }
        if (event.length && event.join('\n').trim() !== '[DONE]') {
            const token = getText(JSON.parse(event.join('\n')));
            if (token) yield token;
        }
    } finally {
        lines.close();
        response.body.destroy();
    }
}

/** Return the same response format as the other SillyTavern NovelAI models. */
export async function generateXialong(body, key, res, signal, fetch) {
    if (typeof body.input !== 'string' || !body.input.trim()) {
        return res.status(400).json({ error: { message: 'Xialong needs a text prompt.' } });
    }
    try {
        const upstream = await fetch(COMPLETIONS_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
            body: JSON.stringify(createXialongRequest(body)),
            signal,
        });
        if (!upstream.ok) {
            const status = upstream.status === 401 ? 400 : upstream.status;
            const detail = await upstream.json().catch(() => ({}));
            const message = detail.message ?? detail.error?.message
                ?? (upstream.status === 403 ? 'Xialong requires NovelAI Opus.' : 'NovelAI returned HTTP ' + upstream.status);
            return res.status(status).json({ error: { message } });
        }

        let output = '';
        for await (const token of parseXialongResponse(upstream)) {
            if (body.streaming) {
                if (!res.headersSent) res.type('text/event-stream');
                if (!res.write('data: ' + JSON.stringify({ token }) + '\n\n')) {
                    await once(res, 'drain', { signal });
                }
            } else {
                output += token;
            }
        }
        if (body.streaming) {
            if (!res.headersSent) return res.status(502).json({ error: { message: 'NovelAI returned no completion text.' } });
            return res.end();
        }
        if (!output) return res.status(502).json({ error: { message: 'NovelAI returned no completion text.' } });
        return res.json({ output });
    } catch {
        if (signal?.aborted || res.destroyed) return;
        const message = 'Could not read the Xialong response from NovelAI.';
        if (res.headersSent) return res.end('data: ' + JSON.stringify({ error: { message } }) + '\n\n');
        return res.status(502).json({ error: { message } });
    }
}
