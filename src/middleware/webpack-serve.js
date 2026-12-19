import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import webpack from 'webpack';
import getPublicLibConfig from '../../webpack.config.js';
import { serverDirectory } from '../server-directory.js';

const BUILD_STAMP_FILE = '.build-stamp';

/**
 * Gets the modification time of a path, or 0 if it does not exist.
 * @param {string} targetPath Path to check
 * @returns {number} Modification time in milliseconds
 */
function getMtime(targetPath) {
    try {
        return fs.statSync(targetPath).mtimeMs;
    } catch {
        return 0;
    }
}

/**
 * Builds a stamp that changes whenever the bundled frontend libraries may need
 * to be recompiled. The application version is already part of the Webpack
 * cache directory name, so only local inputs are checked here.
 * @returns {string} Build stamp
 */
function getBuildStamp() {
    const inputs = [
        webpack.version,
        getMtime(path.join(serverDirectory, 'public', 'lib.js')),
        getMtime(path.join(serverDirectory, 'package-lock.json')),
        getMtime(path.join(serverDirectory, 'node_modules')),
        // Build inputs that affect the compiled output: the webpack config and
        // this middleware itself. Without these, editing either would not
        // trigger a recompile and could leave a stale `lib.js` bundle.
        getMtime(path.join(serverDirectory, 'webpack.config.js')),
        getMtime(fileURLToPath(import.meta.url)),
    ];

    return crypto.createHash('sha256').update(inputs.join(':')).digest('hex');
}

export default function getWebpackServeMiddleware() {
    /**
     * A very spartan recreation of webpack-dev-middleware.
     * @param {import('express').Request} req Request object.
     * @param {import('express').Response} res Response object.
     * @param {import('express').NextFunction} next Next function.
     * @type {import('express').RequestHandler}
     */
    function devMiddleware(req, res, next) {
        if (req.method !== 'GET') {
            return next();
        }

        const parsedPath = path.parse(req.path);
        if (parsedPath.dir !== '/' || parsedPath.base !== 'lib.js') {
            return next();
        }

        const publicLibConfig = getPublicLibConfig();
        const outputPath = publicLibConfig.output?.path;
        const outputFile = publicLibConfig.output?.filename;

        // `/lib.js` is compiled JavaScript, so it must be revalidated on every
        // request (ETag/304) to avoid serving a stale bundle after an update.
        return res.sendFile(outputFile, { root: outputPath, headers: { 'Cache-Control': 'no-cache' } });
    }

    /**
     * Wait until Webpack is done compiling.
     * @param {object} param Parameters.
     * @param {boolean} [param.forceDist=false] Whether to force the use the /dist folder.
     * @param {boolean} [param.pruneCache=false] Whether to prune old cache directories before compiling.
     * @param {boolean} [param.skipIfFresh=true] Whether to skip compilation when the output is up to date.
     * @returns {Promise<void>}
     */
    devMiddleware.runWebpackCompiler = ({ forceDist = false, pruneCache = false, skipIfFresh = true } = {}) => {
        const publicLibConfig = getPublicLibConfig({ forceDist, pruneCache });
        const outputPath = publicLibConfig.output?.path;
        const outputFile = publicLibConfig.output?.filename;
        const stampFile = path.join(outputPath, BUILD_STAMP_FILE);
        const stamp = getBuildStamp();

        if (skipIfFresh && fs.existsSync(path.join(outputPath, outputFile))) {
            try {
                if (fs.readFileSync(stampFile, 'utf8').trim() === stamp) {
                    console.log('Frontend libraries are up to date, skipping compilation.');
                    return Promise.resolve();
                }
            } catch {
                // No stamp yet, compile.
            }
        }

        console.log();
        console.log('Compiling frontend libraries...');

        const compiler = webpack(publicLibConfig);

        return new Promise((resolve) => {
            compiler.run((_error, stats) => {
                const output = stats?.toString(publicLibConfig.stats);
                if (output) {
                    console.log(output);
                    console.log();
                }
                compiler.close(() => {
                    try {
                        fs.writeFileSync(stampFile, stamp, 'utf8');
                    } catch (error) {
                        console.warn('Failed to write the frontend build stamp:', error.message);
                    }
                    resolve();
                });
            });
        });
    };

    return devMiddleware;
}
