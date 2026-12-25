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
    const url = message.match(/https?:\/\/\S+/i)?.[0] ?? requestUrl;
    // Only the host is shown, because some request addresses contain the API key.
    const host = url && URL.canParse(url) ? new URL(url).host : 'the server';
    const reason = message.match(/: ([^:]+)$/)?.[1] ?? (message || error.code);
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
 * @param {boolean} [isEventStream] Whether the client reads server-sent events
 * @returns {void}
 */
export function endBrokenResponse(from, to, error, isEventStream = /^text\/event-stream/i.test(from.headers.get('content-type') ?? '')) {
    // The client is gone, for example because the user pressed Stop.
    if (to.writableEnded || to.destroyed || error?.name === 'AbortError') {
        to.end();
        return;
    }

    const body = generationErrorBody(error, from.url);
    if (!to.headersSent) {
        to.statusMessage = '';
        to.status(502).send(body);
        return;
    }

    // The line break ends a line that was cut off. The client drops what came before the event name.
    to.end(isEventStream ? `\nevent: connection_dropped\ndata: ${JSON.stringify(body)}\n\n` : undefined);
}
