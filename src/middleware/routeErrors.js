import Layer from 'express/lib/router/layer.js';

/**
 * Makes rejected promises of route handlers reach the error handling of Express.
 *
 * Express 4 ignores what a handler returns, so an async handler that throws outside of its own
 * try block leaves a rejection nobody handles. Express 5 passes it to `next`; this does the same.
 * Applies to every router of the process, including those registered by server plugins.
 */
export function forwardRouteRejections() {
    Layer.prototype.handle_request = function handle(req, res, next) {
        const fn = this.handle;

        if (fn.length > 3) {
            // not a standard request handler
            return next();
        }

        try {
            const result = fn(req, res, next);
            if (result instanceof Promise) {
                result.catch(error => next(error ?? new Error('Route handler failed without an error')));
            }
        } catch (error) {
            next(error);
        }
    };
}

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
