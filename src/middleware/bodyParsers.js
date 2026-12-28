import bodyParser from 'body-parser';

/** @type {import('express').RequestHandler[]} */
export const bodyParsers = [
    bodyParser.json({ limit: '500mb' }),
    bodyParser.urlencoded({ extended: true, limit: '500mb' }),
    // Express 4 provided an empty object even when neither parser handled the request.
    (request, _response, next) => {
        request.body ??= {};
        next();
    },
];
