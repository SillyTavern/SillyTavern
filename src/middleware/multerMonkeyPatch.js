import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import multer from 'multer';
import { getConfigValue } from '../util.js';

const MEGABYTE = 1024 * 1024;

/**
 * Decodes a file name from Latin1 to UTF-8.
 * @param {string} str Input string
 * @returns {string} Decoded file name
 */
function decodeFileName(str) {
    return Buffer.from(str, 'latin1').toString('utf-8');
}

/**
 * Middleware to decode file names from Latin1 to UTF-8.
 * See: https://github.com/expressjs/multer/issues/1104
 * @param {import('express').Request} req Request
 * @param {import('express').Response} _res Response
 * @param {import('express').NextFunction} next Next middleware
 */
export default function multerMonkeyPatch(req, _res, next) {
    try {
        if (req.file) {
            req.file.originalname = decodeFileName(req.file.originalname);
        }

        next();
    } catch (error) {
        console.error('Error in multerMonkeyPatch:', error);
        next();
    }
}

/**
 * Middleware to remove the temporary file of an upload once the request is over.
 * Most endpoints move or delete the file themselves. This covers the ones that do not expect a file, and failed requests.
 * @param {import('express').Request} req Request
 * @param {import('express').Response} res Response
 * @param {import('express').NextFunction} next Next middleware
 */
export function removeUploadWhenDone(req, res, next) {
    const uploadPath = req.file?.path;

    if (uploadPath) {
        res.once('close', () => {
            fs.promises.rm(uploadPath, { force: true }).catch(error => {
                console.warn('Could not remove the temporary upload file', uploadPath, error?.message);
            });
        });
    }

    next();
}

/**
 * Creates the middleware that stores the uploaded file of a request in the uploads folder.
 * A file larger than `uploads.maxFileSizeMb` is not stored, and the request is answered with 413.
 * @param {string} uploadsPath Path to the uploads folder
 * @returns {import('express').RequestHandler} Upload middleware
 */
export function getUploadMiddleware(uploadsPath) {
    const maxFileSizeMb = Number(getConfigValue('uploads.maxFileSizeMb', 500, 'number'));
    const fileSize = maxFileSizeMb > 0 ? maxFileSizeMb * MEGABYTE : Infinity;
    const upload = multer({ dest: uploadsPath, limits: { fieldSize: 500 * MEGABYTE, fileSize } }).single('avatar');

    return function (req, res, next) {
        upload(req, res, (error) => {
            if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
                console.warn(`Upload to ${req.originalUrl} rejected: the file is larger than ${maxFileSizeMb} MB. The limit is uploads.maxFileSizeMb in config.yaml.`);
                return res.status(413).send(`The file is larger than the upload limit of ${maxFileSizeMb} MB.`);
            }

            next(error);
        });
    };
}
