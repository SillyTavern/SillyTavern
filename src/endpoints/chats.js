import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import process from 'node:process';

import express from 'express';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import _ from 'lodash';

import validateAvatarUrlMiddleware from '../middleware/validateFileName.js';
import {
    getConfigValue,
    getUniqueName,
    humanizedDateTime,
    tryParse,
    generateTimestamp,
    removeOldBackups,
    formatBytes,
    tryWriteFileSync,
    tryReadFileSync,
    tryDeleteFile,
    readFirstLine,
    isPathUnderParent,
    sanitizeFileName,
} from '../util.js';

const isBackupEnabled = !!getConfigValue('backups.chat.enabled', true, 'boolean');
const maxTotalChatBackups = Number(getConfigValue('backups.chat.maxTotalBackups', -1, 'number'));
const throttleInterval = Number(getConfigValue('backups.chat.throttleInterval', 10_000, 'number'));
const checkIntegrity = !!getConfigValue('backups.chat.checkIntegrity', true, 'boolean');

export const CHAT_BACKUPS_PREFIX = 'chat_';

/**
 * Builds a stable filename key for a chat's backups.
 * Non-ASCII characters are replaced with underscores, so names such as CJK ones
 * would all collapse to the same key and share one backup quota. A short hash of
 * the raw name keeps those keys distinct while ASCII names stay unchanged (#5780).
 * @param {string} name The name of the chat.
 * @returns {string} Sanitized filename key for the backup files.
 */
export function getBackupKey(name) {
    const sanitized = sanitize(name).replace(/[^a-z0-9]/gi, '_').toLowerCase();
    if (/[^\x20-\x7E]/.test(name)) {
        const hash = crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
        return `${sanitized}_${hash}`;
    }
    return sanitized;
}

/**
 * Saves a chat to the backups directory.
 * @param {string} directory The user's backup directory.
 * @param {string} name The name of the chat.
 * @param {string} data The serialized chat to save.
 * @param {string} backupPrefix The file prefix. Typically CHAT_BACKUPS_PREFIX.
 * @returns
 */
function backupChat(directory, name, data, backupPrefix = CHAT_BACKUPS_PREFIX) {
    try {
        if (!isBackupEnabled) { return; }
        if (!fs.existsSync(directory)) {
            console.error(`The chat couldn't be backed up because no directory exists at ${directory}!`);
        }
        name = getBackupKey(name);

        const backupFile = path.join(directory, `${backupPrefix}${name}_${generateTimestamp()}.jsonl`);

        if (typeof data === 'string') {
            tryWriteFileSync(backupFile, data);
        } else if (data && typeof data.sourceFilePath === 'string') {
            if (!fs.existsSync(directory)) {
                fs.mkdirSync(directory, { recursive: true });
            }
            fs.copyFileSync(data.sourceFilePath, backupFile);
        }
        removeOldBackups(directory, `${backupPrefix}${name}_`);
        if (isNaN(maxTotalChatBackups) || maxTotalChatBackups < 0) {
            return;
        }
        removeOldBackups(directory, backupPrefix, maxTotalChatBackups);
    } catch (err) {
        console.error(`Could not backup chat for ${name}`, err);
    }
}

/**
 * @type {Map<string, import('lodash').DebouncedFunc<typeof backupChat>>}
 */
const backupFunctions = new Map();

/**
 * Gets a backup function for a user and chat.
 * Throttling is keyed per user and chat so that rapid saves in one chat cannot
 * swallow the throttled backup of another chat saved in the same window.
 * @param {string} handle User handle
 * @param {string} name The name of the chat, as passed to backupChat
 * @returns {typeof backupChat} Backup function
 */
function getBackupFunction(handle, name) {
    const key = `${handle} ${name}`;
    if (!backupFunctions.has(key)) {
        backupFunctions.set(key, _.throttle(backupChat, throttleInterval, { leading: true, trailing: true }));
    }
    return backupFunctions.get(key) || (() => { });
}

/**
 * Gets a preview message from a chat message string.
 * @param {string} [lastMessage] - The message to truncate
 * @returns {string} A truncated preview of the last message or empty string if no messages
 */
function getPreviewMessage(lastMessage) {
    const strlen = 400;

    if (!lastMessage) {
        return '';
    }

    return lastMessage.length > strlen
        ? '...' + lastMessage.substring(lastMessage.length - strlen)
        : lastMessage;
}

/**
 * @typedef {object} ChatFile
 * @property {string} [pngFile] - The avatar file name of the character the chat belongs to
 * @property {string} [groupId] - The ID of the group the chat belongs to
 * @property {string} filePath - The path to the chat file
 * @property {number} mtime - When the chat file was last changed
 */

/**
 * Lists all chat files of a user: character chats, group chats, and chats that belong to neither.
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @returns {Promise<ChatFile[]>} The chat files, in no particular order
 */
async function listAllChatFiles(directories) {
    /** @type {ChatFile[]} */
    const allChatFiles = [];

    const getCharacterChatFiles = async () => {
        const pngDirents = await fs.promises.readdir(directories.characters, { withFileTypes: true });
        const pngFiles = pngDirents.filter(e => e.isFile() && path.extname(e.name) === '.png').map(e => e.name);

        for (const pngFile of pngFiles) {
            const chatsDirectory = pngFile.replace('.png', '');
            const pathToChats = path.join(directories.chats, chatsDirectory);
            if (!fs.existsSync(pathToChats)) {
                continue;
            }
            const pathStats = await fs.promises.stat(pathToChats);
            if (pathStats.isDirectory()) {
                const chatFiles = await fs.promises.readdir(pathToChats);
                const jsonlFiles = chatFiles.filter(file => path.extname(file) === '.jsonl');

                for (const file of jsonlFiles) {
                    const filePath = path.join(pathToChats, file);
                    const stats = await fs.promises.stat(filePath);
                    allChatFiles.push({ pngFile, filePath, mtime: stats.mtimeMs });
                }
            }
        }
    };

    const getGroupChatFiles = async () => {
        const groupDirents = await fs.promises.readdir(directories.groups, { withFileTypes: true });
        const groups = groupDirents.filter(e => e.isFile() && path.extname(e.name) === '.json').map(e => e.name);

        for (const group of groups) {
            try {
                const groupPath = path.join(directories.groups, group);
                const groupContents = await fs.promises.readFile(groupPath, 'utf8');
                const groupData = JSON.parse(groupContents);

                if (Array.isArray(groupData.chats)) {
                    for (const chat of groupData.chats) {
                        const filePath = path.join(directories.groupChats, sanitize(`${chat}.jsonl`));
                        if (!fs.existsSync(filePath)) {
                            continue;
                        }
                        const stats = await fs.promises.stat(filePath);
                        allChatFiles.push({ groupId: groupData.id, filePath, mtime: stats.mtimeMs });
                    }
                }
            } catch (error) {
                // Skip group files that can't be read or parsed
                continue;
            }
        }
    };

    const getRootChatFiles = async () => {
        const dirents = await fs.promises.readdir(directories.chats, { withFileTypes: true });
        const chatFiles = dirents.filter(e => e.isFile() && path.extname(e.name) === '.jsonl').map(e => e.name);

        for (const file of chatFiles) {
            const filePath = path.join(directories.chats, file);
            const stats = await fs.promises.stat(filePath);
            allChatFiles.push({ filePath, mtime: stats.mtimeMs });
        }
    };

    await Promise.allSettled([getCharacterChatFiles(), getGroupChatFiles(), getRootChatFiles()]);

    return allChatFiles;
}

/**
 * Cuts out the part of a message around the first search term found in it.
 * @param {string} message - The message text
 * @param {string[]} fragments - The lowercase search terms
 * @returns {string} The excerpt
 */
function getMatchPreview(message, fragments) {
    const strlen = 400;
    const lowered = message.toLowerCase();
    const positions = fragments.map(fragment => lowered.indexOf(fragment)).filter(index => index >= 0);
    const start = Math.max(0, Math.min(...positions, message.length) - strlen / 4);
    const end = start + strlen;
    return (start > 0 ? '...' : '') + message.substring(start, end) + (end < message.length ? '...' : '');
}

process.on('exit', () => {
    for (const func of backupFunctions.values()) {
        func.flush();
    }
});

/**
 * Imports a chat from Ooba's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string} Chat data
 */
function importOobaChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const arr of jsonData.data_visible) {
        if (arr[0]) {
            const userMessage = {
                name: userName,
                is_user: true,
                send_date: new Date().toISOString(),
                mes: arr[0],
                extra: {},
            };
            chat.push(userMessage);
        }
        if (arr[1]) {
            const charMessage = {
                name: characterName,
                is_user: false,
                send_date: new Date().toISOString(),
                mes: arr[1],
                extra: {},
            };
            chat.push(charMessage);
        }
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from Agnai's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Chat data
 * @returns {string} Chat data
 */
function importAgnaiChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.messages) {
        const isUser = !!message.userId;
        chat.push({
            name: isUser ? userName : characterName,
            is_user: isUser,
            send_date: new Date().toISOString(),
            mes: message.msg,
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Imports a chat from CAI Tools format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData JSON data
 * @returns {string[]} Converted data
 */
function importCAIChat(userName, characterName, jsonData) {
    /**
     * Converts the chat data to suitable format.
     * @param {object} history Imported chat data
     * @returns {object[]} Converted chat data
     */
    function convert(history) {
        const starter = {
            chat_metadata: {},
            user_name: 'unused',
            character_name: 'unused',
        };

        const historyData = history.msgs.map((msg) => ({
            name: msg.src.is_human ? userName : characterName,
            is_user: msg.src.is_human,
            send_date: new Date().toISOString(),
            mes: msg.text,
            extra: {},
        }));

        return [starter, ...historyData];
    }

    return (jsonData.histories.histories ?? []).map(history => convert(history).map(obj => JSON.stringify(obj)).join('\n'));
}

/**
 * Imports a chat from Kobold Lite format.
 * @param {string} _userName User name
 * @param {string} _characterName Character name
 * @param {object} data JSON data
 * @returns {string} Chat data
 */
function importKoboldLiteChat(_userName, _characterName, data) {
    const inputToken = '{{[INPUT]}}';
    const outputToken = '{{[OUTPUT]}}';

    /** @type {function(string): object} */
    function processKoboldMessage(msg) {
        const isUser = msg.includes(inputToken);
        return {
            name: isUser ? userName : characterName,
            is_user: isUser,
            mes: msg.replaceAll(inputToken, '').replaceAll(outputToken, '').trim(),
            send_date: new Date().toISOString(),
            extra: {},
        };
    }

    // Create the header
    const userName = String(data.savedsettings.chatname);
    const characterName = String(data.savedsettings.chatopponent).split('||$||')[0];
    const header = {
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    };
    // Format messages
    const formattedMessages = data.actions.map(processKoboldMessage);
    // Add prompt if available
    if (data.prompt) {
        formattedMessages.unshift(processKoboldMessage(data.prompt));
    }
    // Combine header and messages
    const chatData = [header, ...formattedMessages];
    return chatData.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Flattens `msg` and `swipes` data from Chub Chat format.
 * Only changes enough to make it compatible with the standard chat serialization format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {string[]} lines serialised JSONL data
 * @returns {string} Converted data
 */
function flattenChubChat(userName, characterName, lines) {
    function flattenSwipe(swipe) {
        return swipe.message ? swipe.message : swipe;
    }

    function convert(line) {
        const lineData = tryParse(line);
        if (!lineData) return line;

        if (lineData.mes && lineData.mes.message) {
            lineData.mes = lineData?.mes.message;
        }

        if (lineData?.swipes && Array.isArray(lineData.swipes)) {
            lineData.swipes = lineData.swipes.map(swipe => flattenSwipe(swipe));
        }

        return JSON.stringify(lineData);
    }

    return (lines ?? []).map(convert).join('\n');
}

/**
 * Removes stored /inject filters from the metadata header of a JSONL chat file.
 * The injections themselves are kept; an imported chat starts without filters
 * until they are set again by running /inject in this installation.
 * @param {string} data JSONL chat file contents
 * @returns {string} Chat file contents without stored inject filters
 */
export function removeInjectFilters(data) {
    const newlineIndex = data.indexOf('\n');
    const headerLine = newlineIndex === -1 ? data : data.slice(0, newlineIndex);
    const rest = newlineIndex === -1 ? '' : data.slice(newlineIndex);
    const header = tryParse(headerLine);
    const injects = header?.chat_metadata?.script_injects;

    if (!_.isPlainObject(injects)) {
        return data;
    }

    let changed = false;
    for (const inject of Object.values(injects)) {
        if (_.isPlainObject(inject) && Object.hasOwn(inject, 'filter')) {
            delete inject.filter;
            changed = true;
        }
    }

    return changed ? JSON.stringify(header) + rest : data;
}

/**
 * Imports a chat from RisuAI format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {object} jsonData Imported chat data
 * @returns {string} Chat data
 */
function importRisuChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.data.message) {
        const isUser = message.role === 'user';
        chat.push({
            name: message.name ?? (isUser ? userName : characterName),
            is_user: isUser,
            send_date: new Date(Number(message.time ?? Date.now())).toISOString(),
            mes: message.data ?? '',
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Checks if the chat being saved has the same integrity as the one being loaded.
 * @param {string} filePath Path to the chat file
 * @param {string} integritySlug Integrity slug
 * @param {import('node:fs').BigIntStats | undefined} before File observed before the header read
 * @returns {Promise<{valid: boolean, saveSequence: number|undefined}>} Whether the chat is intact, and the save sequence stored in its header
 */
async function checkChatIntegrity(filePath, integritySlug, before) {
    if (!before || before.size === 0n) {
        return { valid: true, saveSequence: undefined };
    }

    // Parse the first line of the chat file as JSON. Strip a UTF-8 BOM an external editor may have added.
    const firstLine = await readFirstLine(filePath);
    const jsonData = tryParse(String(firstLine ?? '').replace(/^\uFEFF/, ''));

    // If the first line of a non-empty file is not a JSON object, the file may be corrupted or truncated.
    // Fail the check so the client asks for an explicit overwrite confirmation instead of silently losing data.
    if (typeof jsonData !== 'object' || jsonData === null || Array.isArray(jsonData)) {
        console.warn(`File "${filePath}" is not empty, but its first line could not be parsed as a chat header. Overwriting it requires an explicit confirmation.`);
        return { valid: false, saveSequence: undefined };
    }

    const chatIntegrity = jsonData?.chat_metadata?.integrity;
    const storedSequence = Number(jsonData?.chat_metadata?.save_sequence);
    const saveSequence = Number.isFinite(storedSequence) && storedSequence > 0 ? storedSequence : undefined;

    // If the chat has no integrity metadata, assume it's intact (legacy chats created before integrity checks existed)
    if (!chatIntegrity) {
        console.debug(`File "${filePath}" does not have integrity metadata matching "${integritySlug}". The integrity validation has been skipped.`);
        return { valid: true, saveSequence };
    }

    // Check if the integrity matches
    return { valid: chatIntegrity === integritySlug, saveSequence };
}

/**
 * @typedef {Object} ChatInfo
 * @property {string} [file_id] - The name of the chat file (without extension)
 * @property {string} [file_name] - The name of the chat file (with extension)
 * @property {string} [file_size] - The size of the chat file in a human-readable format
 * @property {number} [chat_items] - The number of chat items in the file
 * @property {boolean} [is_empty] - Whether the file has no messages, at most the header with the chat details
 * @property {string} [mes] - The last message in the chat
 * @property {number|string} [last_mes] - The timestamp of the last message
 * @property {object} [chat_metadata] - Additional chat metadata
 * @property {boolean} [match] - Whether the chat matches the search criteria
 * @property {string} [match_message] - The message that completed the match, if a matcher found one
 */

/**
 * Reads the information from a chat file.
 * @param {string} pathToFile - Path to the chat file
 * @param {object} additionalData - Additional data to include in the result
 * @param {boolean} withMetadata - Whether to read chat metadata
 * @param {ChatMatchFunction|null} matcher - Optional function to match messages
 * @returns {Promise<ChatInfo>}
 *
 * @typedef {(textArray: string[]) => boolean} ChatMatchFunction
 */
export async function getChatInfo(pathToFile, additionalData = {}, withMetadata = false, matcher = null) {
    const parsedPath = path.parse(pathToFile);
    const hasMatcher = (typeof matcher === 'function');

    // A chat that is deleted while a scan is running is not an error: treat it like a corrupted chat and move on.
    const chatVanished = () => {
        console.warn('Chat file was deleted while it was being scanned:', pathToFile);
        return { match: false };
    };

    let stats;
    try {
        stats = await fs.promises.stat(pathToFile);
    } catch (error) {
        if (error.code === 'ENOENT') {
            return chatVanished();
        }
        throw error;
    }

    const chatData = {
        match: false,
        file_id: parsedPath.name,
        file_name: parsedPath.base,
        file_size: formatBytes(stats.size),
        chat_items: 0,
        is_empty: true,
        mes: '[The chat is empty]',
        last_mes: stats.mtimeMs,
        ...additionalData,
    };

    if (stats.size === 0) {
        return chatData;
    }

    return new Promise((res, rej) => {
        const fileStream = fs.createReadStream(pathToFile);

        // The file can still disappear between the stat above and the stream opening
        fileStream.on('error', (error) => {
            if (error.code === 'ENOENT') {
                res(chatVanished());
                return;
            }
            rej(error);
        });

        const rl = readline.createInterface({
            input: fileStream,
            crlfDelay: Infinity,
        });

        // readline re-emits input stream errors; without a listener the emit throws
        rl.on('error', (error) => {
            if (error.code === 'ENOENT') {
                res(chatVanished());
                return;
            }
            rej(error);
        });

        let lastLine;
        let itemCounter = 0;
        let hasAnyMatch = false;
        let matchBuffer = [];
        rl.on('line', (line) => {
            if (withMetadata && itemCounter === 0) {
                const jsonData = tryParse(line);
                if (jsonData && _.isObjectLike(jsonData.chat_metadata)) {
                    chatData.chat_metadata = jsonData.chat_metadata;
                }
            }
            // Skip matching if any match was already found
            if (hasMatcher && !hasAnyMatch && itemCounter > 0) {
                const jsonData = tryParse(line);
                if (jsonData) {
                    matchBuffer.push(jsonData.mes || '');
                    if (matcher(matchBuffer)) {
                        hasAnyMatch = true;
                        chatData.match_message = String(jsonData.mes || '');
                        matchBuffer = [];
                    }
                }
            }
            itemCounter++;
            lastLine = line;
        });
        rl.on('close', () => {
            if (lastLine) {
                const jsonData = tryParse(lastLine);
                if (jsonData && (jsonData.name || jsonData.character_name || jsonData.chat_metadata)) {
                    chatData.chat_items = (itemCounter - 1);
                    // A single line is the header, unless it is a message from a file without one
                    chatData.is_empty = itemCounter === 1 && jsonData.mes === undefined;
                    chatData.mes = chatData.is_empty ? chatData.mes : (jsonData.mes || '[The message is empty]');
                    chatData.last_mes = jsonData.send_date || new Date(Math.round(stats.mtimeMs)).toISOString();
                    chatData.match = hasMatcher ? hasAnyMatch : true;

                    res(chatData);
                } else {
                    // The last line is unparseable or lacks known fields (e.g. a truncated write or an external edit).
                    // Resolve a degraded preview from the stat data instead of hiding an otherwise intact chat
                    // from the chat list, search and recents.
                    console.warn('Found an invalid or corrupted last line in a chat file:', pathToFile);
                    // Exclude both the metadata line and the unreadable trailing line.
                    chatData.chat_items = Math.max(itemCounter - 2, 0);
                    chatData.is_empty = false;
                    chatData.mes = '[The message is empty]';
                    chatData.match = hasMatcher ? hasAnyMatch : true;
                    res(chatData);
                }
            } else {
                // The file was truncated after the stat reported a non-zero size; treat it like an empty chat
                res(chatData);
            }
        });
    });
}

export const router = express.Router();

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error
class StaleChatSaveError extends Error {
    constructor(...params) {
        super(...params);
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, StaleChatSaveError);
        }
        this.date = new Date();
    }
}

class IntegrityMismatchError extends Error {
    constructor(...params) {
        // Pass remaining arguments (including vendor specific ones) to parent constructor
        super(...params);
        // Maintains proper stack trace for where our error was thrown (non-standard)
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, IntegrityMismatchError);
        }
        this.date = new Date();
    }
}

export class AppendConflictError extends Error {
    constructor(...params) {
        super(...params);
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, AppendConflictError);
        }
    }
}

const TAIL_HASH_BYTES = 4096;

/** @type {Map<string, Promise<any>>} */
const chatFileLocks = new Map();

/**
 * Serializes concurrent write operations targeting the same chat file.
 * @template T
 * @param {string} filePath Target chat file path
 * @param {() => Promise<T>} fn Exclusive async callback
 * @returns {Promise<T>}
 */
async function withChatFileLock(filePath, fn) {
    const key = path.resolve(filePath);
    const previous = chatFileLocks.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    const chain = previous.then(() => current);
    chatFileLocks.set(key, chain);

    await previous;
    try {
        return await fn();
    } finally {
        release();
        if (chatFileLocks.get(key) === chain) {
            chatFileLocks.delete(key);
        }
    }
}

/**
 * Reads the file byte size, trailing SHA-256 hash (up to 4 KB), and trailing LF state in O(1) I/O.
 * @param {string} filePath Target chat file path
 * @returns {Promise<{ size: number, tailHash: string, endsWithNewline: boolean } | null>}
 */
export async function getChatFileTailState(filePath) {
    let fh;
    try {
        fh = await fs.promises.open(filePath, 'r');
        const stats = await fh.stat();
        const size = stats.size;
        if (size === 0) {
            return { size: 0, tailHash: '', endsWithNewline: false };
        }
        const readLen = Math.min(size, TAIL_HASH_BYTES);
        const buffer = Buffer.allocUnsafe(readLen);
        const { bytesRead } = await fh.read(buffer, 0, readLen, size - readLen);
        const slice = bytesRead === readLen ? buffer : buffer.subarray(0, bytesRead);
        const tailHash = crypto.createHash('sha256').update(slice).digest('hex');
        return {
            size,
            tailHash,
            endsWithNewline: bytesRead > 0 && slice[bytesRead - 1] === 0x0A,
        };
    } catch (error) {
        if (error?.code === 'ENOENT') {
            return null;
        }
        throw error;
    } finally {
        await fh?.close();
    }
}

/**
 * Tries to save the chat data to a file, performing an integrity check if required.
 * @param {Array} chatData The chat array to save.
 * @param {string} filePath Target file path for the data.
 * @param {boolean} skipIntegrityCheck If undefined, the chat's integrity will not be checked.
 * @param {string} handle The users handle, passed to getBackupFunction.
 * @param {string} cardName Passed to backupChat.
 * @param {string} backupDirectory Passed to backupChat.
 * @param {boolean} [isNewChat] The client just started this chat, so it must not replace a chat that has messages.
 * @returns {Promise<{ file_size: number, tail_hash: string }>}
 */
export async function trySaveChat(chatData, filePath, skipIntegrityCheck = false, handle, cardName, backupDirectory, isNewChat = false) {
    return withChatFileLock(filePath, async () => {
        const jsonlData = chatData?.map(m => JSON.stringify(m)).join('\n');

        const doIntegrityCheck = (checkIntegrity && !skipIntegrityCheck);
        const chatIntegritySlug = doIntegrityCheck ? chatData?.[0]?.chat_metadata?.integrity : undefined;
        const incomingSequence = Number(chatData?.[0]?.chat_metadata?.save_sequence);
        const saveSequence = Number.isFinite(incomingSequence) && incomingSequence > 0 ? incomingSequence : undefined;

        // Existing files with an integrity slug should not be overwritten if incoming metadata lost its slug
        if (doIntegrityCheck) {
            // A stream can still read a matching header from an unlinked or replaced file.
            const before = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
            const { valid, saveSequence: storedSequence } = await checkChatIntegrity(filePath, chatIntegritySlug, before);
            const after = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
            // Metadata changes can update ctime even when the chat contents are unchanged.
            if (before?.ino !== after?.ino || before?.mtimeNs !== after?.mtimeNs || before?.size !== after?.size) {
                throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". The file changed during the integrity check.`);
            }
            if (!valid) {
                throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". The expected integrity slug was "${chatIntegritySlug}".`);
            }
            // A save that was issued before the save already in the file must not replace it.
            // This happens when a slow request arrives after a newer save went through, e.g.
            // after the client released its save lock on the hard timeout (#6572). Saves
            // without a sequence (older clients) keep the previous last-writer-wins behavior.
            if (saveSequence !== undefined && storedSequence !== undefined && saveSequence < storedSequence) {
                throw new StaleChatSaveError(`Stale chat save for "${filePath}". Save sequence ${saveSequence} is older than the stored sequence ${storedSequence}.`);
            }
        }

        // A chat the client just started must not replace a file that already has messages: the client never loaded them.
        if (doIntegrityCheck && isNewChat && (tryReadFileSync(filePath) ?? '').split('\n').filter(line => line.trim() && tryParse(line) !== null).length > 1) {
            throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". A new chat would replace an existing chat.`);
        }

        // A confirmed overwrite (skipIntegrityCheck === true) replaces the existing chat file,
        // which would permanently destroy the previous content. Before the file is overwritten,
        // snapshot its current bytes so the user can always restore the pre-overwrite state.
        // This must run synchronously (bypassing the throttled backup function) to guarantee the
        // snapshot is on disk before the overwrite below. The dedicated prefix keeps these
        // snapshots separate from regular backups while still being listable and restorable
        // through the backup browser (they start with the CHAT_BACKUPS_PREFIX guard).
        if (skipIntegrityCheck) {
            const previousContent = tryReadFileSync(filePath);
            if (previousContent) {
                backupChat(backupDirectory, cardName, previousContent, 'chat_pre_overwrite_');
            }
        }

        tryWriteFileSync(filePath, jsonlData);
        getBackupFunction(handle, cardName)(backupDirectory, cardName, jsonlData);
        const tailState = await getChatFileTailState(filePath);
        return {
            file_size: tailState?.size ?? 0,
            tail_hash: tailState?.tailHash ?? '',
        };
    });
}

/**
 * Appends new messages to an existing chat JSONL file after verifying integrity and disk tail state.
 * Throws AppendConflictError when the file changed externally so the client can fall back to full save.
 * @param {object[]} messages Non-empty array of new messages to append.
 * @param {string} filePath Target chat file path.
 * @param {object} options Append verification and backup options.
 * @param {number} options.expectedSize Expected current byte size of the chat file.
 * @param {string} options.expectedTailHash Expected SHA-256 hash of the trailing bytes.
 * @param {string} [options.integritySlug] Expected chat_metadata.integrity slug.
 * @param {string} options.handle User handle for backup throttling.
 * @param {string} options.cardName Card name for backup key.
 * @param {string} options.backupDirectory User backup directory.
 * @returns {Promise<{ file_size: number, tail_hash: string }>}
 */
export async function tryAppendChat(messages, filePath, { expectedSize, expectedTailHash, integritySlug, handle, cardName, backupDirectory }) {
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error('The request\'s body.messages must be a non-empty array.');
    }

    const serializedLines = [];
    for (const message of messages) {
        if (typeof message !== 'object' || message === null || Array.isArray(message)) {
            throw new Error('Each appended message must be a JSON object.');
        }
        serializedLines.push(JSON.stringify(message));
    }

    if (!Number.isInteger(expectedSize) || expectedSize <= 0 || typeof expectedTailHash !== 'string' || !expectedTailHash) {
        throw new AppendConflictError('Missing or invalid expected file state.');
    }

    return withChatFileLock(filePath, async () => {
        const tailState = await getChatFileTailState(filePath);
        if (!tailState || tailState.size === 0) {
            throw new AppendConflictError(`Chat file "${filePath}" does not exist or is empty.`);
        }

        if (checkIntegrity) {
            const before = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
            const { valid } = await checkChatIntegrity(filePath, integritySlug, before);
            const after = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
            if (before?.ino !== after?.ino || before?.mtimeNs !== after?.mtimeNs || before?.size !== after?.size) {
                throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". The file changed during the integrity check.`);
            }
            if (!valid) {
                throw new IntegrityMismatchError(`Chat integrity check failed for "${filePath}". The expected integrity slug was "${integritySlug}".`);
            }
        }

        if (tailState.size !== expectedSize || tailState.tailHash !== expectedTailHash) {
            throw new AppendConflictError(`Chat file "${filePath}" changed on disk since last sync.`);
        }

        const prefix = tailState.endsWithNewline ? '' : '\n';
        const chunk = prefix + serializedLines.join('\n');
        await fs.promises.appendFile(filePath, chunk, 'utf8');

        const newState = await getChatFileTailState(filePath);
        getBackupFunction(handle, cardName)(backupDirectory, cardName, { sourceFilePath: filePath });

        return {
            file_size: newState?.size ?? (tailState.size + Buffer.byteLength(chunk, 'utf8')),
            tail_hash: newState?.tailHash ?? '',
        };
    });
}

router.post('/save', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const handle = request.user.profile.handle;
        const cardName = String(request.body.avatar_url).replace('.png', '');
        const chatData = request.body.chat;
        const chatFileName = `${String(request.body.file_name)}.jsonl`;
        const chatFilePath = path.join(request.user.directories.chats, cardName, sanitize(chatFileName));
        if (!isPathUnderParent(request.user.directories.chats, chatFilePath)) {
            return response.sendStatus(400);
        }

        if (Array.isArray(chatData)) {
            const state = await trySaveChat(chatData, chatFilePath, request.body.force, handle, cardName, request.user.directories.backups, request.body.new_chat);
            return response.send({ ok: true, ...state });
        } else {
            return response.status(400).send({ error: 'The request\'s body.chat is not an array.' });
        }
    } catch (error) {
        if (error instanceof StaleChatSaveError) {
            console.warn(error.message);
            return response.status(409).send({ error: 'stale_save' });
        }
        if (error instanceof IntegrityMismatchError) {
            console.error(error.message);
            return response.status(400).send({ error: 'integrity' });
        }
        console.error(error);
        return response.status(500).send({ error: 'An error has occurred, see the console logs for more information.' });
    }
});

router.post('/append', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body?.file_name) {
            return response.status(400).send({ error: 'The request\'s body.file_name is required.' });
        }
        const handle = request.user.profile.handle;
        const cardName = String(request.body.avatar_url).replace('.png', '');
        const messages = request.body.messages;
        const chatFileName = `${String(request.body.file_name)}.jsonl`;
        const chatFilePath = path.join(request.user.directories.chats, cardName, sanitize(chatFileName));
        if (!isPathUnderParent(request.user.directories.chats, chatFilePath)) {
            return response.sendStatus(400);
        }

        if (!Array.isArray(messages) || messages.length === 0 || messages.some(m => typeof m !== 'object' || m === null || Array.isArray(m))) {
            return response.status(400).send({ error: 'The request\'s body.messages must be a non-empty array of objects.' });
        }

        const state = await tryAppendChat(messages, chatFilePath, {
            expectedSize: Number(request.body.expected_size),
            expectedTailHash: request.body.expected_tail_hash,
            integritySlug: request.body.integrity,
            handle,
            cardName,
            backupDirectory: request.user.directories.backups,
        });
        return response.send({ ok: true, ...state });
    } catch (error) {
        if (error instanceof IntegrityMismatchError) {
            console.error(error.message);
            return response.status(400).send({ error: 'integrity' });
        }
        if (error instanceof AppendConflictError) {
            return response.status(409).send({ error: 'stale' });
        }
        console.error(error);
        return response.status(500).send({ error: 'An error has occurred, see the console logs for more information.' });
    }
});

/**
 * Gets the chat as an object.
 * @param {string} chatFilePath The full chat file path.
 * @returns {Array} [] if the file is missing or empty. Throws if the file or any of its lines cannot be read.
 */
export function getChatData(chatFilePath) {
    let chatData = [];

    // A missing file is an empty chat. A file that exists but cannot be read must not look like one.
    let chatJSON = '';
    try {
        chatJSON = fs.readFileSync(chatFilePath, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
    }
    if (chatJSON.length > 0) {
        // Strip a UTF-8 BOM an external editor may have added, so that the header can be parsed.
        const lines = chatJSON.replace(/^\uFEFF/, '').split('\n').filter(line => line.trim());
        // A line that can't be parsed would be left out of the chat and lost at its next save, so the chat must not load.
        // A null line holds no message. It is saved when the chat array has a gap.
        chatData = lines.map(line => {
            const data = tryParse(line);
            if (data === undefined) {
                throw new Error(`A line of ${chatFilePath} could not be read`);
            }
            return data;
        }).filter(x => x);
    } else {
        console.warn(`File not found: ${chatFilePath}. The chat does not exist or is empty.`);
    }

    return chatData;
}

router.post('/get', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const dirName = String(request.body.avatar_url).replace('.png', '');
        const directoryPath = path.join(request.user.directories.chats, dirName);
        if (!isPathUnderParent(request.user.directories.chats, directoryPath)) {
            return response.sendStatus(400);
        }
        const chatDirExists = fs.existsSync(directoryPath);

        //if no chat dir for the character is found, make one with the character name
        if (!chatDirExists) {
            fs.mkdirSync(directoryPath);
            return response.send({});
        }

        if (!request.body.file_name) {
            return response.send({});
        }

        const chatFileName = `${String(request.body.file_name)}.jsonl`;
        const chatFilePath = path.join(directoryPath, sanitize(chatFileName));

        const data = getChatData(chatFilePath);
        const tailState = await getChatFileTailState(chatFilePath);
        if (tailState && tailState.size > 0 && tailState.tailHash) {
            response.setHeader('X-Chat-File-Size', String(tailState.size));
            response.setHeader('X-Chat-Tail-Hash', tailState.tailHash);
        }
        return response.send(data);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body || !request.body.original_file || !request.body.renamed_file) {
            return response.sendStatus(400);
        }

        const pathToFolder = request.body.is_group
            ? request.user.directories.groupChats
            : path.join(request.user.directories.chats, String(request.body.avatar_url).replace('.png', ''));
        if (!request.body.is_group && !isPathUnderParent(request.user.directories.chats, pathToFolder)) {
            return response.sendStatus(400);
        }
        const pathToOriginalFile = path.join(pathToFolder, sanitize(request.body.original_file));
        const pathToRenamedFile = path.join(pathToFolder, sanitize(request.body.renamed_file));
        const sanitizedFileName = path.parse(pathToRenamedFile).name;
        console.debug('Old chat name', pathToOriginalFile);
        console.debug('New chat name', pathToRenamedFile);

        if (!fs.existsSync(pathToOriginalFile) || fs.existsSync(pathToRenamedFile)) {
            console.error('Either Source or Destination files are not available');
            return response.status(400).send({ error: true });
        }

        fs.copyFileSync(pathToOriginalFile, pathToRenamedFile);
        fs.unlinkSync(pathToOriginalFile);
        console.info('Successfully renamed chat file.');
        return response.send({ ok: true, sanitizedFileName });
    } catch (error) {
        console.error('Error renaming chat file:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/delete', validateAvatarUrlMiddleware, function (request, response) {
    try {
        if (!path.extname(request.body.chatfile)) {
            request.body.chatfile += '.jsonl';
        }

        const dirName = String(request.body.avatar_url).replace('.png', '');
        const chatFileName = String(request.body.chatfile);
        const chatFilePath = path.join(request.user.directories.chats, dirName, sanitize(chatFileName));
        if (!isPathUnderParent(request.user.directories.chats, chatFilePath)) {
            return response.sendStatus(400);
        }
        //Return success if the file was deleted.
        if (tryDeleteFile(chatFilePath)) {
            return response.send({ ok: true });
        } else {
            console.error('The chat file was not deleted.');
            return response.sendStatus(400);
        }
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body.file || (!request.body.avatar_url && request.body.is_group === false)) {
        return response.sendStatus(400);
    }
    const pathToFolder = request.body.is_group
        ? request.user.directories.groupChats
        : path.join(request.user.directories.chats, String(request.body.avatar_url).replace('.png', ''));
    const filename = path.join(pathToFolder, sanitize(request.body.file));
    if (!request.body.is_group && !isPathUnderParent(request.user.directories.chats, filename)) {
        return response.sendStatus(400);
    }
    let exportfilename = request.body.exportfilename;
    if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        const errorMessage = {
            message: `Could not find JSONL file to export. Source chat file: ${filename}.`,
        };
        console.error(errorMessage.message);
        return response.status(404).json(errorMessage);
    }
    try {
        // Short path for JSONL files
        if (request.body.format === 'jsonl') {
            try {
                const rawFile = fs.readFileSync(filename, 'utf8');
                const successMessage = {
                    message: `Chat saved to ${exportfilename}`,
                    result: rawFile,
                };

                console.info(`Chat exported as ${exportfilename}`);
                return response.status(200).json(successMessage);
            } catch (err) {
                console.error(err);
                const errorMessage = {
                    message: `Could not read JSONL file to export. Source chat file: ${filename}.`,
                };
                console.error(errorMessage.message);
                return response.status(500).json(errorMessage);
            }
        }

        const readStream = fs.createReadStream(filename);
        const rl = readline.createInterface({
            input: readStream,
        });
        // Stream errors arrive after this handler returned; without a listener they stop the server
        rl.on('error', (error) => {
            console.error('Chat export failed.', error);
            if (!response.headersSent) {
                response.sendStatus(500);
            }
        });
        let buffer = '';
        rl.on('line', (line) => {
            const data = tryParse(line);
            // Skip lines that are no messages, and non-printable/prompt-hidden messages
            if (!data || data.is_system) {
                return;
            }
            if (data.mes) {
                const name = data.name;
                const message = (data?.extra?.display_text || data?.mes || '').replace(/\r?\n/g, '\n');
                buffer += (`${name}: ${message}\n\n`);
            }
        });
        rl.on('close', () => {
            const successMessage = {
                message: `Chat saved to ${exportfilename}`,
                result: buffer,
            };
            console.info(`Chat exported as ${exportfilename}`);
            return response.status(200).json(successMessage);
        });
    } catch (err) {
        console.error('chat export failed.', err);
        return response.sendStatus(400);
    }
});

router.post('/group/import', function (request, response) {
    try {
        const filedata = request.file;

        if (!filedata) {
            return response.sendStatus(400);
        }

        const chatname = humanizedDateTime();
        const pathToUpload = path.join(filedata.destination, filedata.filename);
        const pathToNewFile = path.join(request.user.directories.groupChats, `${chatname}.jsonl`);
        const data = fs.readFileSync(pathToUpload, 'utf8');
        const importedData = removeInjectFilters(data);
        if (importedData !== data) {
            writeFileAtomicSync(pathToNewFile, importedData, 'utf8');
        } else {
            fs.copyFileSync(pathToUpload, pathToNewFile);
        }
        fs.unlinkSync(pathToUpload);
        return response.send({ res: chatname });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    }
});

router.post('/import', validateAvatarUrlMiddleware, function (request, response) {
    if (!request.body) return response.sendStatus(400);

    const format = request.body.file_type;
    const avatarUrl = (request.body.avatar_url).replace('.png', '');
    const characterName = sanitize(request.body.character_name) || 'Character';
    const userName = sanitize(request.body.user_name) || 'User';
    const fileNames = [];

    if (!request.file) {
        return response.sendStatus(400);
    }

    const directoryPath = path.join(request.user.directories.chats, avatarUrl);
    if (!isPathUnderParent(request.user.directories.chats, directoryPath)) {
        return response.sendStatus(400);
    }

    try {
        const pathToUpload = path.join(request.file.destination, request.file.filename);
        const data = fs.readFileSync(pathToUpload, 'utf8');

        if (format === 'json') {
            fs.unlinkSync(pathToUpload);
            const jsonData = JSON.parse(data);

            /** @type {function(string, string, object): string|string[]} */
            let importFunc;

            if (jsonData.savedsettings !== undefined) { // Kobold Lite format
                importFunc = importKoboldLiteChat;
            } else if (jsonData.histories !== undefined) { // CAI Tools format
                importFunc = importCAIChat;
            } else if (Array.isArray(jsonData.data_visible)) { // oobabooga's format
                importFunc = importOobaChat;
            } else if (Array.isArray(jsonData.messages)) { // Agnai's format
                importFunc = importAgnaiChat;
            } else if (jsonData.type === 'risuChat') { // RisuAI format
                importFunc = importRisuChat;
            } else { // Unknown format
                console.error('Incorrect chat format .json');
                return response.send({ error: true });
            }

            const handleChat = (chat) => {
                const base = `${characterName} - ${humanizedDateTime()} imported`;
                const name = getUniqueName(base, candidate => fs.existsSync(path.join(directoryPath, `${candidate}.jsonl`)), { startIndex: 0 });
                if (!name) {
                    throw new Error('Could not allocate an imported chat name');
                }
                const fileName = `${name}.jsonl`;
                const filePath = path.join(directoryPath, fileName);
                fileNames.push(fileName);
                writeFileAtomicSync(filePath, chat, 'utf8');
            };

            const chat = importFunc(userName, characterName, jsonData);

            if (Array.isArray(chat)) {
                chat.forEach(handleChat);
            } else {
                handleChat(chat);
            }

            return response.send({ res: true, fileNames });
        }

        if (format === 'jsonl') {
            const importedData = removeInjectFilters(data);
            let lines = importedData.split('\n');
            const header = lines[0];

            const jsonData = JSON.parse(header);

            if (!(jsonData.user_name !== undefined || jsonData.name !== undefined || jsonData.chat_metadata !== undefined)) {
                console.error('Incorrect chat format .jsonl');
                return response.send({ error: true });
            }

            // Do a tiny bit of work to import Chub Chat data
            // Processing the entire file is so fast that it's not worth checking if it's a Chub chat first
            let flattenedChat = importedData;
            try {
                // flattening is unlikely to break, but it's not worth failing to
                // import normal chats in an attempt to import a Chub chat
                flattenedChat = flattenChubChat(userName, characterName, lines);
            } catch (error) {
                console.warn('Failed to flatten Chub Chat data: ', error);
            }

            const fileName = `${characterName} - ${humanizedDateTime()} imported.jsonl`;
            const filePath = path.join(directoryPath, fileName);
            fileNames.push(fileName);
            if (flattenedChat !== data) {
                writeFileAtomicSync(filePath, flattenedChat, 'utf8');
            } else {
                fs.copyFileSync(pathToUpload, filePath);
            }
            fs.unlinkSync(pathToUpload);
            response.send({ res: true, fileNames });
        }
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    }
});

router.post('/group/get', (request, response) => {
    if (!request.body || !request.body.id) {
        return response.sendStatus(400);
    }

    const id = request.body.id;
    const chatFilePath = path.join(request.user.directories.groupChats, sanitize(`${id}.jsonl`));

    try {
        return response.send(getChatData(chatFilePath));
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/group/info', async (request, response) => {
    try {
        if (!request.body || !request.body.id) {
            return response.sendStatus(400);
        }

        const id = request.body.id;
        const chatFilePath = path.join(request.user.directories.groupChats, sanitize(`${id}.jsonl`));

        const chatInfo = await getChatInfo(chatFilePath);
        return response.send(chatInfo);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/group/delete', (request, response) => {
    try {
        if (!request.body || !request.body.id) {
            return response.sendStatus(400);
        }

        const id = request.body.id;
        const chatFilePath = path.join(request.user.directories.groupChats, sanitize(`${id}.jsonl`));

        //Return success if the file was deleted.
        if (tryDeleteFile(chatFilePath)) {
            return response.send({ ok: true });
        } else {
            console.error('The group chat file was not deleted.');
            return response.sendStatus(400);
        }
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/group/save', async function (request, response) {
    try {
        if (!request.body || !request.body.id) {
            return response.sendStatus(400);
        }

        const id = request.body.id;
        const handle = request.user.profile.handle;
        const chatFilePath = path.join(request.user.directories.groupChats, sanitize(`${id}.jsonl`));
        const chatData = request.body.chat;

        if (Array.isArray(chatData)) {
            await trySaveChat(chatData, chatFilePath, request.body.force, handle, String(id), request.user.directories.backups, request.body.new_chat);
            return response.send({ ok: true });
        } else {
            return response.status(400).send({ error: 'The request\'s body.chat is not an array.' });
        }
    } catch (error) {
        if (error instanceof StaleChatSaveError) {
            console.warn(error.message);
            return response.status(409).send({ error: 'stale_save' });
        }
        if (error instanceof IntegrityMismatchError) {
            console.error(error.message);
            return response.status(400).send({ error: 'integrity' });
        }
        console.error(error);
        return response.status(500).send({ error: 'An error has occurred, see the console logs for more information.' });
    }
});

router.post('/search', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const { query, avatar_url, group_id, all, max } = request.body;

        /** @type {Partial<ChatFile>[]} */
        let chatFiles = [];

        if (all) {
            // Every chat of the user, latest first
            chatFiles = (await listAllChatFiles(request.user.directories)).sort((a, b) => b.mtime - a.mtime);
        } else if (group_id) {
            // Find group's chat IDs first
            const groupDir = path.join(request.user.directories.groups);
            const groupFiles = fs.readdirSync(groupDir)
                .filter(file => path.extname(file) === '.json');

            let targetGroup;
            for (const groupFile of groupFiles) {
                try {
                    const groupData = JSON.parse(fs.readFileSync(path.join(groupDir, groupFile), 'utf8'));
                    if (groupData.id === group_id) {
                        targetGroup = groupData;
                        break;
                    }
                } catch (error) {
                    console.warn(groupFile, 'group file is corrupted:', error);
                }
            }

            if (!Array.isArray(targetGroup?.chats)) {
                return response.send([]);
            }

            // Find group chat files for given group ID
            const groupChatsDir = path.join(request.user.directories.groupChats);
            chatFiles = targetGroup.chats
                .map(chatId => ({ filePath: path.join(groupChatsDir, sanitize(`${chatId}.jsonl`)) }))
                .filter(({ filePath }) => fs.existsSync(filePath));
        } else {
            // Regular character chat directory
            const character_name = sanitizeFileName(String(avatar_url ?? '').replace('.png', ''));
            const directoryPath = path.join(request.user.directories.chats, character_name);

            if (!character_name || !fs.existsSync(directoryPath)) {
                return response.send([]);
            }

            chatFiles = fs.readdirSync(directoryPath)
                .filter(file => path.extname(file) === '.jsonl')
                .map(fileName => ({ filePath: path.join(directoryPath, fileName) }));
        }

        /**
         * @type {SearchChatResult[]}
         * @typedef {object} SearchChatResult
         * @property {string} [file_name] - The name of the chat file
         * @property {string} [file_size] - The size of the chat file in a human-readable format
         * @property {number} [message_count] - The number of messages in the chat
         * @property {number|string} [last_mes] - The timestamp of the last message
         * @property {boolean} [is_empty] - Whether the chat has no messages
         * @property {string} [preview_message] - A preview of the last message
         * @property {string} [match_message] - An excerpt of the message that matched the query, if one did
         * @property {string} [avatar] - The avatar of the character the chat belongs to, when searching all chats
         * @property {string} [group] - The ID of the group the chat belongs to, when searching all chats
         */
        const results = [];

        /** @type {string[]} */
        const fragments = query ? query.trim().toLowerCase().split(/\s+/).filter(x => x) : [];

        /**
         * Creates a matcher for one chat. The terms may be spread over several messages, and the matcher is called
         * again for every message added, so it remembers the terms it still has to find and only reads the last one.
         * @returns {ChatMatchFunction}
         */
        const createTextMatcher = () => {
            let missing = fragments;
            return (textArray) => {
                const text = String(textArray.at(-1) ?? '').toLowerCase();
                missing = missing.filter(fragment => !text.includes(fragment));
                return missing.length === 0;
            };
        };

        const limit = Number(max) > 0 ? Number(max) : Number.MAX_SAFE_INTEGER;

        for (const { filePath, pngFile, groupId } of chatFiles) {
            if (results.length >= limit) {
                break;
            }

            const matcher = query ? createTextMatcher() : null;
            const chatInfo = await getChatInfo(filePath, {}, false, matcher);
            const hasMatch = chatInfo.match || createTextMatcher()([chatInfo.file_id ?? '']);

            // Skip corrupted or invalid chat files
            if (!chatInfo.file_name) {
                continue;
            }

            // Empty chats without a file name match are skipped when searching with a query
            if (query && chatInfo.chat_items === 0 && !hasMatch) {
                continue;
            }

            // If no search query or a match was found, include the chat in results
            if (!query || hasMatch) {
                results.push({
                    file_name: chatInfo.file_id,
                    file_size: chatInfo.file_size,
                    message_count: chatInfo.chat_items,
                    is_empty: chatInfo.is_empty,
                    last_mes: chatInfo.last_mes,
                    preview_message: getPreviewMessage(chatInfo.mes),
                    match_message: chatInfo.match_message ? getMatchPreview(chatInfo.match_message, fragments) : undefined,
                    avatar: pngFile,
                    group: groupId,
                });
            }
        }

        return response.send(results);
    } catch (error) {
        console.error('Chat search error:', error);
        return response.status(500).json({ error: 'Search failed' });
    }
});

router.post('/recent', async function (request, response) {
    try {
        /** @type {import('../../public/scripts/welcome-screen.js').PinnedChat[]} */
        const pinnedChats = Array.isArray(request.body.pinned) ? request.body.pinned : [];
        const allChatFiles = await listAllChatFiles(request.user.directories);

        const max = parseInt(request.body.max ?? Number.MAX_SAFE_INTEGER) + pinnedChats.length;
        const isPinned = (/** @type {ChatFile} */ chatFile) => pinnedChats.some(p => p.file_name === path.basename(chatFile.filePath) && (p.avatar === chatFile.pngFile || p.group === chatFile.groupId));
        const recentChats = allChatFiles.sort((a, b) => {
            const isAPinned = isPinned(a);
            const isBPinned = isPinned(b);

            if (isAPinned && !isBPinned) return -1;
            if (!isAPinned && isBPinned) return 1;

            return b.mtime - a.mtime;
        }).slice(0, max);
        const jsonFilesPromise = recentChats.map((file) => {
            const withMetadata = !!request.body.metadata;
            return file.groupId
                ? getChatInfo(file.filePath, { group: file.groupId }, withMetadata)
                : getChatInfo(file.filePath, { avatar: file.pngFile }, withMetadata);
        });

        const chatData = (await Promise.allSettled(jsonFilesPromise)).filter(x => x.status === 'fulfilled').map(x => x.value);
        const validFiles = chatData.filter(i => i.file_name);

        return response.send(validFiles);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
