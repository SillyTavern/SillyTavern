import { afterEach, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';
import { setConfigFilePath } from '../src/util.js';

/** @type {typeof import('../src/endpoints/data-maid.js').DataMaidService} */
let DataMaidService;

beforeAll(async () => {
    setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
    ({ DataMaidService } = await import('../src/endpoints/data-maid.js'));
});

/**
 * Builds a real temporary user directory layout matching `USER_DIRECTORY_TEMPLATE`.
 * @param {string} rootDir Temporary user root directory
 * @returns {import('../src/users.js').UserDirectoryList}
 */
function createUserDirectories(rootDir) {
    /** @type {any} */
    const directories = {};
    for (const [key, relativePath] of Object.entries(USER_DIRECTORY_TEMPLATE)) {
        const fullPath = path.join(rootDir, relativePath);
        fs.mkdirSync(fullPath, { recursive: true });
        directories[key] = fullPath;
    }
    return directories;
}

/**
 * Writes a JSONL file from an array of JSON objects.
 * @param {string} filePath Destination JSONL path
 * @param {object[]} lines Records to serialize
 */
function writeJsonl(filePath, lines) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, lines.map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8');
}

/**
 * Creates a dummy file on disk, ensuring its parent directory exists.
 * @param {string} filePath File path to create
 */
function touchFile(filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'test-content', 'utf8');
}

describe('DataMaidService swipe attachment retention', () => {
    /** @type {string} */
    let tempDir;
    /** @type {import('../src/users.js').UserDirectoryList} */
    let directories;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-data-maid-'));
        directories = createUserDirectories(tempDir);
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('retains images and videos referenced only by non-active swipes in solo chats', async () => {
        const charImgDir = path.join(directories.userImages, 'Alice');
        const activeImg = path.join(charImgDir, 'active.png');
        const swipeMediaImg = path.join(charImgDir, 'swipe-media.png');
        const encodedSwipeImg = path.join(charImgDir, 'photo #1.png');
        const legacyImage = path.join(charImgDir, 'legacy-image.png');
        const legacyVideo = path.join(charImgDir, 'legacy-video.mp4');
        const legacyImageSwipe = path.join(charImgDir, 'legacy-swipe.png');
        const orphanImg = path.join(charImgDir, 'orphan.png');

        for (const filePath of [activeImg, swipeMediaImg, encodedSwipeImg, legacyImage, legacyVideo, legacyImageSwipe, orphanImg]) {
            touchFile(filePath);
        }

        writeJsonl(path.join(directories.chats, 'Alice', 'chat1.jsonl'), [
            { user_name: 'User', character_name: 'Alice', chat_metadata: {} },
            {
                name: 'Alice',
                is_user: false,
                mes: 'Active swipe text',
                swipe_id: 2,
                swipes: ['Swipe 0', 'Swipe 1', 'Active swipe text', 'Swipe 3'],
                extra: {
                    media: [{ url: 'user/images/Alice/active.png', type: 'image' }],
                },
                swipe_info: [
                    {
                        extra: {
                            media: [
                                { url: 'user/images/Alice/swipe-media.png', type: 'image' },
                                { url: 'user/images/Alice/photo%20%231.png', type: 'image' },
                            ],
                        },
                    },
                    null,
                    {
                        extra: {
                            media: [{ url: 'user/images/Alice/active.png', type: 'image' }],
                        },
                    },
                    {
                        extra: {
                            image: 'user/images/Alice/legacy-image.png',
                            video: 'user/images/Alice/legacy-video.mp4',
                            image_swipes: ['user/images/Alice/legacy-swipe.png', null],
                        },
                    },
                ],
            },
        ]);

        const service = new DataMaidService('test-user', directories);
        const report = await service.generateReport();

        expect(report.images).toEqual([orphanImg]);
    });

    test('retains files referenced only by non-active swipes in solo chats', async () => {
        const activeFile = path.join(directories.files, 'active.txt');
        const swipeFilesEntry = path.join(directories.files, 'swipe-modern.txt');
        const swipeLegacyFile = path.join(directories.files, 'swipe-legacy.txt');
        const orphanFile = path.join(directories.files, 'orphan.txt');

        for (const filePath of [activeFile, swipeFilesEntry, swipeLegacyFile, orphanFile]) {
            touchFile(filePath);
        }

        writeJsonl(path.join(directories.chats, 'Alice', 'chat1.jsonl'), [
            { user_name: 'User', character_name: 'Alice', chat_metadata: {} },
            {
                name: 'Alice',
                is_user: false,
                mes: 'Active swipe without files',
                swipe_id: 1,
                swipes: ['Swipe 0', 'Active swipe without files', 'Swipe 2'],
                extra: {},
                swipe_info: [
                    {
                        extra: {
                            files: [{ url: 'user/files/swipe-modern.txt', name: 'swipe-modern.txt' }],
                        },
                    },
                    null,
                    {
                        extra: {
                            file: { url: 'user/files/swipe-legacy.txt', name: 'swipe-legacy.txt' },
                        },
                    },
                ],
            },
            {
                name: 'User',
                is_user: true,
                mes: 'Message with active file',
                extra: {
                    files: [{ url: 'user/files/active.txt', name: 'active.txt' }],
                },
            },
        ]);

        const service = new DataMaidService('test-user', directories);
        const report = await service.generateReport();

        expect(report.files).toEqual([orphanFile]);
    });

    test('retains images and files referenced only by non-active swipes in group chats', async () => {
        const groupImgDir = path.join(directories.userImages, 'Bob');
        const swipeImg = path.join(groupImgDir, 'group-swipe.png');
        const orphanImg = path.join(groupImgDir, 'group-orphan.png');
        const swipeFile = path.join(directories.files, 'group-swipe.txt');
        const orphanFile = path.join(directories.files, 'group-orphan.txt');

        for (const filePath of [swipeImg, orphanImg, swipeFile, orphanFile]) {
            touchFile(filePath);
        }

        writeJsonl(path.join(directories.groupChats, 'group-chat-1.jsonl'), [
            { chat_metadata: {} },
            {
                name: 'Bob',
                is_user: false,
                mes: 'Second swipe',
                swipe_id: 1,
                swipes: ['First swipe', 'Second swipe'],
                swipe_info: [
                    {
                        extra: {
                            media: [
                                { url: 'https://example.com/remote.png', type: 'image' },
                                { url: 'user/images/Bob/group-swipe.png', type: 'image' },
                            ],
                            files: [{ url: 'user/files/group-swipe.txt', name: 'group-swipe.txt' }],
                        },
                    },
                    { extra: {} },
                ],
            },
        ]);

        const service = new DataMaidService('test-user', directories);
        const report = await service.generateReport();

        expect(report.images).toEqual([orphanImg]);
        expect(report.files).toEqual([orphanFile]);
    });

    test.each([
        {
            label: 'legacy image',
            reportKey: 'images',
            targetPath: dirs => path.join(dirs.userImages, 'Alice', 'only-image.png'),
            orphanPath: dirs => path.join(dirs.userImages, 'Alice', 'orphan.png'),
            swipeExtra: { image: 'user/images/Alice/only-image.png' },
        },
        {
            label: 'legacy video',
            reportKey: 'images',
            targetPath: dirs => path.join(dirs.userImages, 'Alice', 'only-video.mp4'),
            orphanPath: dirs => path.join(dirs.userImages, 'Alice', 'orphan.png'),
            swipeExtra: { video: 'user/images/Alice/only-video.mp4' },
        },
        {
            label: 'legacy image_swipes',
            reportKey: 'images',
            targetPath: dirs => path.join(dirs.userImages, 'Alice', 'only-image-swipe.png'),
            orphanPath: dirs => path.join(dirs.userImages, 'Alice', 'orphan.png'),
            swipeExtra: { image_swipes: ['user/images/Alice/only-image-swipe.png'] },
        },
        {
            label: 'legacy file',
            reportKey: 'files',
            targetPath: dirs => path.join(dirs.files, 'only-file.txt'),
            orphanPath: dirs => path.join(dirs.files, 'orphan.txt'),
            swipeExtra: { file: { url: 'user/files/only-file.txt', name: 'only-file.txt' } },
        },
    ])('retains $label when it is the sole attachment on a non-active swipe', async ({ reportKey, targetPath, orphanPath, swipeExtra }) => {
        const retained = targetPath(directories);
        const orphan = orphanPath(directories);
        touchFile(retained);
        touchFile(orphan);

        writeJsonl(path.join(directories.chats, 'Alice', 'legacy.jsonl'), [
            { user_name: 'User', character_name: 'Alice', chat_metadata: {} },
            {
                name: 'Alice',
                is_user: false,
                mes: 'Active swipe without attachments',
                swipe_id: 1,
                swipes: ['Legacy swipe', 'Active swipe without attachments'],
                extra: {},
                swipe_info: [
                    { extra: swipeExtra },
                    { extra: {} },
                ],
            },
        ]);

        const service = new DataMaidService('test-user', directories);
        const report = await service.generateReport();

        expect(report[reportKey]).toEqual([orphan]);
    });

    test('handles large chats with many swipe-only attachment matches without overflowing the call stack', async () => {
        const swipeImg = path.join(directories.userImages, 'Alice', 'bulk-swipe.png');
        const activeImg = path.join(directories.userImages, 'Alice', 'other-active.png');
        const orphanImg = path.join(directories.userImages, 'Alice', 'bulk-orphan.png');
        const swipeFile = path.join(directories.files, 'bulk-swipe.txt');
        const activeFile = path.join(directories.files, 'other-active.txt');
        const orphanFile = path.join(directories.files, 'bulk-orphan.txt');

        for (const filePath of [swipeImg, activeImg, orphanImg, swipeFile, activeFile, orphanFile]) {
            touchFile(filePath);
        }

        const bulkChatPath = path.join(directories.chats, 'Alice', 'large.jsonl');
        fs.mkdirSync(path.dirname(bulkChatPath), { recursive: true });
        const header = JSON.stringify({ user_name: 'User', character_name: 'Alice', chat_metadata: {} }) + '\n';
        const messageLine = JSON.stringify({
            swipe_info: [{
                extra: {
                    media: [{ url: 'user/images/Alice/bulk-swipe.png', type: 'image' }],
                    files: [{ url: 'user/files/bulk-swipe.txt', name: 'bulk-swipe.txt' }],
                },
            }],
        }) + '\n';
        fs.writeFileSync(bulkChatPath, header + messageLine.repeat(130000), 'utf8');

        writeJsonl(path.join(directories.chats, 'Alice', 'other.jsonl'), [
            { user_name: 'User', character_name: 'Alice', chat_metadata: {} },
            {
                name: 'Alice',
                is_user: false,
                mes: 'Active',
                extra: {
                    media: [{ url: 'user/images/Alice/other-active.png', type: 'image' }],
                    files: [{ url: 'user/files/other-active.txt', name: 'other-active.txt' }],
                },
            },
        ]);

        const service = new DataMaidService('test-user', directories);
        const report = await service.generateReport();

        expect(report.images).toEqual([orphanImg]);
        expect(report.files).toEqual([orphanFile]);
    });
});
