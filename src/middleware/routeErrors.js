/**
 * Answers a request whose handler failed. Has to be registered after all routes.
 * @param {any} error Error passed to `next`
 * @param {import('express').Request} request Request object
 * @param {import('express').Response} response Response object
 * @param {import('express').NextFunction} _next Next function. Unused, but Express tells error handlers apart by their four arguments.
 */
export function routeErrorMiddleware(error, request, response, _next) {
    // Body parsers and similar middleware set the status they want to answer with
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;

    if (status >= 500) {
        console.error(`Request failed: ${request.method} ${request.path}`, error);
    } else {
        console.warn(`Request rejected: ${request.method} ${request.path}: ${error?.message}`);
    }

    if (response.headersSent) {
        return response.end();
    }

    return response.sendStatus(status);
}
