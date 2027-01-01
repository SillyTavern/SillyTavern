import express from 'express';
import fs, { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { CHAT_BACKUPS_PREFIX, getChatInfo } from './chats.js';

export const router = express.Router();

router.post('/chat/get', async (request, response) => {
    try {
        const backupFiles = await fsPromises
            .readdir(request.user.directories.backups, { withFileTypes: true })
            .then(d => d.filter(d => d.isFile() && path.extname(d.name) === '.jsonl' && d.name.startsWith(CHAT_BACKUPS_PREFIX)).map(d => d.name));

        const backupModels = new Array(backupFiles.length);
        let next = 0;
        async function readPreviews() {
            while (next < backupFiles.length && !response.destroyed && !response.headersSent) {
                const index = next++;
                const filePath = path.join(request.user.directories.backups, backupFiles[index]);
                backupModels[index] = await getChatInfo(filePath, {}, false, null, 256 * 1024);
            }
        }

        await Promise.all(Array.from({ length: Math.min(4, backupFiles.length) }, readPreviews));
        if (!response.destroyed) {
            return response.json(backupModels.filter(info => info?.file_name));
        }
    } catch (error) {
        console.error(error);
        if (!response.destroyed) {
            return response.sendStatus(500);
        }
    }
});

router.post('/chat/delete', async (request, response) => {
    try {
        const { name } = request.body;
        const filePath = path.join(request.user.directories.backups, sanitize(name));

        // Only ever delete a file that is unambiguously a chat backup:
        // `chat_` prefix AND `.jsonl` extension. This makes it impossible to remove
        // settings snapshots or unrelated files that merely start with the prefix.
        const baseName = path.basename(filePath);
        if (!baseName.startsWith(CHAT_BACKUPS_PREFIX) || path.extname(baseName) !== '.jsonl') {
            console.warn('Attempt to delete non-chat backup file:', name);
            return response.sendStatus(400);
        }

        if (!fs.existsSync(filePath)) {
            return response.sendStatus(404);
        }

        await fsPromises.unlink(filePath);
        return response.sendStatus(200);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/chat/download', async (request, response) => {
    try {
        const { name } = request.body;
        const filePath = path.join(request.user.directories.backups, sanitize(name));

        const baseName = path.basename(filePath);
        if (!baseName.startsWith(CHAT_BACKUPS_PREFIX) || path.extname(baseName) !== '.jsonl') {
            console.warn('Attempt to download non-chat backup file:', name);
            return response.sendStatus(400);
        }

        if (!fs.existsSync(filePath)) {
            return response.sendStatus(404);
        }

        return response.download(filePath);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
