/**
 * Describes a connection that closed before the whole reply arrived.
 * @param {any} error Caught error
 * @param {string} [requestUrl] Address of the request, for errors that don't name it
 * @returns {string|null} Message for the user, or null for any other error
 */
export function droppedConnectionMessage(error, requestUrl) {
    if (!['ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error?.code)) {
        return null;
    }

    const message = String(error.message ?? '');
    const address = /https?:\/\/\S+/i;
    const url = message.match(address)?.[0] ?? requestUrl;
    // Only the host is shown, because some request addresses contain the API key.
    const host = url && URL.canParse(url) ? new URL(url).host : 'the server';
    // A fetch error may have no separate reason, or include another address in it.
    const detail = message.match(/: (.+)$/)?.[1]?.trim() || message.trim();
    const reason = detail && !address.test(detail) ? detail : error.code;
    return `The connection to ${host} dropped before the full reply arrived. Reason: ${reason}`;
}

/**
 * Builds the response body for a failed generation request.
 * Chat Completion clients read error.message, Text Completion clients read response.
 * @param {any} error Caught error
 * @param {string} [requestUrl] Address of the request, for errors that don't name it
 * @returns {{ error: { message: string }, response: string }} Error body
 */
export function generationErrorBody(error, requestUrl) {
    // Some request addresses contain the API key, so only their origin is shown.
    const message = droppedConnectionMessage(error, requestUrl) ?? String(error?.message || 'Unknown error occurred')
        .replace(/https?:\/\/\S+/gi, url => URL.canParse(url) ? new URL(url).origin : '');
    return { error: { message }, response: message };
}

/**
 * Ends a response whose source broke off, and tells the client why.
 * @param {import('node-fetch').Response} from Response that broke off
 * @param {import('express').Response} to Response to the client
 * @param {any} error Caught error
 * @param {object} [options] Forwarding options
 * @param {boolean} [options.isEventStream] Whether the client reads server-sent events
 * @param {(text: string) => string} [options.transformErrorText] Same filter as for HTTP errors
 * @returns {void}
 */
export function endBrokenResponse(from, to, error, { isEventStream, transformErrorText } = {}) {
    // The client is gone, for example because the user pressed Stop.
    if (to.writableEnded || to.destroyed || error?.name === 'AbortError') {
        to.end();
        return;
    }

    const body = generationErrorBody(error, from.url);
    if (transformErrorText) {
        body.error.message = transformErrorText(body.error.message);
        body.response = body.error.message;
    }
    console.warn('Streaming request failed:', body.error.message);
    if (!to.headersSent) {
        to.statusMessage = '';
        to.status(502).send(body);
        return;
    }

    // The line break ends a line that was cut off. The client drops what came before the event name.
    isEventStream ??= /^text\/event-stream/i.test(from.headers.get('content-type') ?? '');
    to.end(isEventStream ? `\nevent: connection_dropped\ndata: ${JSON.stringify(body)}\n\n` : undefined);
}
