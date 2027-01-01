import path from 'node:path';
import fs from 'node:fs';

import vectra from 'vectra';
import express from 'express';
import sanitize from 'sanitize-filename';

import { getConfigValue, sanitizeFileName } from '../util.js';

import { getNomicAIBatchVector, getNomicAIVector } from '../vectors/nomicai-vectors.js';
import { getOpenAIVector, getOpenAIBatchVector } from '../vectors/openai-vectors.js';
import { getTransformersVector, getTransformersBatchVector } from '../vectors/embedding.js';
import { getExtrasVector, getExtrasBatchVector } from '../vectors/extras-vectors.js';
import { getMakerSuiteVector, getMakerSuiteBatchVector } from '../vectors/google-vectors.js';
import { getVertexVector, getVertexBatchVector } from '../vectors/google-vectors.js';
import { getCohereVector, getCohereBatchVector } from '../vectors/cohere-vectors.js';
import { getLlamaCppVector, getLlamaCppBatchVector } from '../vectors/llamacpp-vectors.js';
import { getVllmVector, getVllmBatchVector } from '../vectors/vllm-vectors.js';
import { getOllamaVector, getOllamaBatchVector } from '../vectors/ollama-vectors.js';

// Don't forget to add new sources to the SOURCES array
const SOURCES = [
    'transformers',
    'mistral',
    'openai',
    'extras',
    'palm',
    'togetherai',
    'nomicai',
    'cohere',
    'ollama',
    'llamacpp',
    'vllm',
    'webllm',
    'koboldcpp',
    'vertexai',
    'electronhub',
    'openrouter',
    'chutes',
    'nanogpt',
    'siliconflow',
    'workers_ai',
];

/**
 * Gets the vector for the given text from the given source.
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string} text - The text to get the vector for
 * @param {boolean} isQuery - If the text is a query for embedding search
 * @param {import('../users.js').UserDirectoryList} directories - The directories object for the user
 * @returns {Promise<number[]>} - The vector for the text
 */
async function getVector(source, sourceSettings, text, isQuery, directories) {
    switch (source) {
        case 'nomicai':
            return getNomicAIVector(text, source, directories);
        case 'togetherai':
        case 'mistral':
        case 'openai':
            return getOpenAIVector(text, source, directories, sourceSettings.model);
        case 'electronhub':
            return getOpenAIVector(text, source, directories, sourceSettings.model);
        case 'openrouter':
            return getOpenAIVector(text, source, directories, sourceSettings.model);
        case 'transformers':
            return getTransformersVector(text);
        case 'extras':
            return getExtrasVector(text, sourceSettings.extrasUrl, sourceSettings.extrasKey);
        case 'palm':
            return getMakerSuiteVector(text, sourceSettings.model, sourceSettings.request);
        case 'vertexai':
            return getVertexVector(text, sourceSettings.model, sourceSettings.request);
        case 'cohere':
            return getCohereVector(text, isQuery, directories, sourceSettings.model);
        case 'llamacpp':
            return getLlamaCppVector(text, sourceSettings.apiUrl, sourceSettings.model, directories);
        case 'vllm':
            return getVllmVector(text, sourceSettings.apiUrl, sourceSettings.model, directories);
        case 'ollama':
            return getOllamaVector(text, sourceSettings.apiUrl, sourceSettings.model, sourceSettings.keep, directories);
        case 'webllm':
            return sourceSettings.embeddings[text];
        case 'koboldcpp':
            return sourceSettings.embeddings[text];
        case 'chutes':
            return getOpenAIVector(text, source, directories, sourceSettings.model);
        case 'nanogpt':
            return getOpenAIVector(text, source, directories, sourceSettings.model);
        case 'siliconflow':
            return getOpenAIVector(text, source, directories, sourceSettings.model, sourceSettings.urlOverride);
        case 'workers_ai':
            return getOpenAIVector(text, source, directories, sourceSettings.model, sourceSettings.urlOverride);
    }

    throw new Error(`Unknown vector source ${source}`);
}

/**
 * Gets the vector for the given text batch from the given source.
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string[]} texts - The array of texts to get the vector for
 * @param {boolean} isQuery - If the text is a query for embedding search
 * @param {import('../users.js').UserDirectoryList} directories - The directories object for the user
 * @returns {Promise<number[][]>} - The array of vectors for the texts
 */
async function getBatchVector(source, sourceSettings, texts, isQuery, directories) {
    const batchSize = 10;
    const batches = Array(Math.ceil(texts.length / batchSize)).fill(undefined).map((_, i) => texts.slice(i * batchSize, i * batchSize + batchSize));

    let results = [];
    for (let batch of batches) {
        switch (source) {
            case 'nomicai':
                results.push(...await getNomicAIBatchVector(batch, source, directories));
                break;
            case 'togetherai':
            case 'mistral':
            case 'openai':
                results.push(...await getOpenAIBatchVector(batch, source, directories, sourceSettings.model));
                break;
            case 'electronhub':
                results.push(...await getOpenAIBatchVector(batch, source, directories, sourceSettings.model));
                break;
            case 'openrouter':
                results.push(...await getOpenAIBatchVector(batch, source, directories, sourceSettings.model));
                break;
            case 'transformers':
                results.push(...await getTransformersBatchVector(batch));
                break;
            case 'extras':
                results.push(...await getExtrasBatchVector(batch, sourceSettings.extrasUrl, sourceSettings.extrasKey));
                break;
            case 'palm':
                results.push(...await getMakerSuiteBatchVector(batch, sourceSettings.model, sourceSettings.request));
                break;
            case 'vertexai':
                results.push(...await getVertexBatchVector(batch, sourceSettings.model, sourceSettings.request));
                break;
            case 'cohere':
                results.push(...await getCohereBatchVector(batch, isQuery, directories, sourceSettings.model));
                break;
            case 'llamacpp':
                results.push(...await getLlamaCppBatchVector(batch, sourceSettings.apiUrl, sourceSettings.model, directories));
                break;
            case 'vllm':
                results.push(...await getVllmBatchVector(batch, sourceSettings.apiUrl, sourceSettings.model, directories));
                break;
            case 'ollama':
                results.push(...await getOllamaBatchVector(batch, sourceSettings.apiUrl, sourceSettings.model, sourceSettings.keep, directories));
                break;
            case 'webllm':
                results.push(...batch.map(x => sourceSettings.embeddings[x]));
                break;
            case 'koboldcpp':
                results.push(...batch.map(x => sourceSettings.embeddings[x]));
                break;
            case 'chutes':
                results.push(...await getOpenAIBatchVector(batch, source, directories, sourceSettings.model));
                break;
            case 'nanogpt':
                results.push(...await getOpenAIBatchVector(batch, source, directories, sourceSettings.model));
                break;
            case 'siliconflow':
                results.push(...await getOpenAIBatchVector(batch, source, directories, sourceSettings.model, sourceSettings.urlOverride));
                break;
            case 'workers_ai':
                results.push(...await getOpenAIBatchVector(batch, source, directories, sourceSettings.model, sourceSettings.urlOverride));
                break;
            default:
                throw new Error(`Unknown vector source ${source}`);
        }
    }

    return results;
}

/**
 * Extracts settings for the vectorization sources from the HTTP request headers.
 * @param {string} source - Which source to extract settings for.
 * @param {object} request - The HTTP request object.
 * @returns {object} - An object that can be used as `sourceSettings` in functions that take that parameter.
 */
function getSourceSettings(source, request) {
    switch (source) {
        case 'togetherai':
            return {
                model: String(request.body.model),
            };
        case 'openai':
            return {
                model: String(request.body.model),
            };
        case 'electronhub':
            return {
                model: String(request.body.model || 'text-embedding-3-small'),
            };
        case 'openrouter':
            return {
                model: String(request.body.model) || 'openai/text-embedding-3-large',
            };
        case 'cohere':
            return {
                model: String(request.body.model),
            };
        case 'llamacpp':
            return {
                apiUrl: String(request.body.apiUrl),
                model: String(request.body.model || ''),
            };
        case 'vllm':
            return {
                apiUrl: String(request.body.apiUrl),
                model: String(request.body.model),
            };
        case 'ollama':
            return {
                apiUrl: String(request.body.apiUrl),
                model: String(request.body.model),
                keep: Boolean(request.body.keep),
            };
        case 'extras':
            return {
                extrasUrl: String(request.body.extrasUrl),
                extrasKey: String(request.body.extrasKey),
            };
        case 'transformers':
            return {
                model: getConfigValue('extensions.models.embedding', ''),
            };
        case 'palm':
        case 'vertexai':
            return {
                model: String(request.body.model || 'text-embedding-005'),
                request: request, // Pass the request object to get API key and URL
            };
        case 'mistral':
            return {
                model: 'mistral-embed',
            };
        case 'nomicai':
            return {
                model: 'nomic-embed-text-v1.5',
            };
        case 'webllm':
            return {
                model: String(request.body.model),
                embeddings: request.body.embeddings ?? {},
            };
        case 'koboldcpp':
            return {
                model: String(request.body.model),
                embeddings: request.body.embeddings ?? {},
            };
        case 'chutes':
            return {
                model: String(request.body.model || 'chutes-qwen-qwen3-embedding-8b'),
            };
        case 'nanogpt':
            return {
                model: String(request.body.model || 'text-embedding-3-small'),
            };
        case 'siliconflow':
            return {
                model: String(request.body.model || 'Qwen/Qwen3-Embedding-0.6B'),
                urlOverride: request.body.siliconflow_endpoint === 'cn'
                    ? 'https://api.siliconflow.cn/v1' : null,
            };
        case 'workers_ai': {
            const accountId = String(request.body.workers_ai_account_id || '').trim();
            return {
                model: String(request.body.model || '@cf/baai/bge-m3'),
                urlOverride: accountId
                    ? `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1`
                    : null,
            };
        }
        default:
            return {};
    }
}

/**
 * Gets the model scope for the source.
 * @param {object} sourceSettings - The settings for the source
 * @returns {string} The model scope for the source
 */
function getModelScope(sourceSettings) {
    return (sourceSettings?.model || '');
}

// Register each operation before waiting so a queued purge also blocks later child operations.
const pendingOperations = new Set();

/**
 * Serialize access to overlapping index directories within this server process.
 * @template T
 * @param {string} directory Target directory
 * @param {() => Promise<T>} run Index operation
 * @returns {Promise<T>} Operation result
 */
async function withPathLock(directory, run) {
    const absolute = path.resolve(directory);
    const key = (process.platform === 'win32' ? absolute.toLowerCase() : absolute) + path.sep;
    const blockers = [];
    for (const entry of pendingOperations) {
        if (key.startsWith(entry.key) || entry.key.startsWith(key)) {
            blockers.push(entry.done);
        }
    }

    const result = Promise.all(blockers).then(run);
    const entry = { key, done: result.then(() => {}, () => {}) };
    pendingOperations.add(entry);
    try {
        return await result;
    } finally {
        pendingOperations.delete(entry);
    }
}

/**
 * Gets the index for the vector collection
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {object} sourceSettings - The model for the source
 * @returns {vectra.LocalIndex} - The index for the collection
 */
function getIndex(directories, collectionId, source, sourceSettings) {
    const model = getModelScope(sourceSettings);
    const sourceFolder = sanitizeFileName(source);
    const collectionFolder = sanitizeFileName(collectionId);
    if (!sourceFolder || !collectionFolder) {
        throw new Error('Vector source or collection ID is empty after sanitizing');
    }
    const pathToFile = path.join(directories.vectors, sourceFolder, collectionFolder, sanitize(model));
    return new vectra.LocalIndex(pathToFile);
}

/**
 * @template T
 * @param {vectra.LocalIndex} store Collection index
 * @param {() => Promise<T>} run Operation on the initialized index
 * @returns {Promise<T>} Operation result
 */
function withIndex(store, run) {
    return withPathLock(store.folderPath, async () => {
        if (!await store.isIndexCreated()) {
            await store.createIndex();
        }
        return run();
    });
}

/**
 * Inserts items into the vector collection
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {{ hash: number; text: string; index: number; }[]} items - The items to insert
 */
async function insertVectorItems(directories, collectionId, source, sourceSettings, items) {
    const store = getIndex(directories, collectionId, source, sourceSettings);
    const vectors = await getBatchVector(source, sourceSettings, items.map(x => x.text), false, directories);
    return withIndex(store, async () => {
        await store.beginUpdate();
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const vector = vectors[i];
            await store.upsertItem({ vector: vector, metadata: { hash: item.hash, text: item.text, index: item.index } });
        }
        await store.endUpdate();
    });
}

/**
 * Gets the hashes of the items in the vector collection
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @returns {Promise<number[]>} - The hashes of the items in the collection
 */
async function getSavedHashes(directories, collectionId, source, sourceSettings) {
    const store = getIndex(directories, collectionId, source, sourceSettings);
    return withIndex(store, async () => {
        const items = await store.listItems();
        const hashes = items.map(x => Number(x.metadata.hash));
        return hashes;
    });
}

/**
 * Deletes items from the vector collection by hash
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {number[]} hashes - The hashes of the items to delete
 */
async function deleteVectorItems(directories, collectionId, source, sourceSettings, hashes) {
    const store = getIndex(directories, collectionId, source, sourceSettings);
    return withIndex(store, async () => {
        const items = await store.listItemsByMetadata({ hash: { '$in': hashes } });
        await store.beginUpdate();
        for (const item of items) {
            await store.deleteItem(item.id);
        }
        await store.endUpdate();
    });
}

/**
 * Gets the query vector for each query text. The client splits a long query
 * into chunks, so each chunk is embedded separately instead of as one input.
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string|string[]} searchText - The text or query text chunks to embed
 * @param {import('../users.js').UserDirectoryList} directories - The directories object for the user
 * @returns {Promise<number[][]>} - The query vectors
 */
async function getQueryVectors(source, sourceSettings, searchText, directories) {
    const searchTexts = Array.isArray(searchText) ? searchText.map(x => String(x)) : [String(searchText)];
    if (searchTexts.length === 1) {
        return [await getVector(source, sourceSettings, searchTexts[0], true, directories)];
    }
    return getBatchVector(source, sourceSettings, searchTexts, true, directories);
}

/**
 * Queries the index with each query vector and returns the top K items by best
 * similarity score. An item matched by several query chunks is returned once.
 * @param {import('vectra').LocalIndex} store - Collection index
 * @param {number[][]} vectors - The query vectors
 * @param {number} topK - The number of results to return
 * @returns {Promise<object[]>} - The top K query results
 */
async function queryVectors(store, vectors, topK) {
    if (vectors.length === 1) {
        return store.queryItems(vectors[0], topK);
    }

    const bestByHash = new Map();
    for (const vector of vectors) {
        const results = await store.queryItems(vector, topK);
        for (const result of results) {
            const hash = Number(result.item.metadata.hash);
            const existing = bestByHash.get(hash);
            if (!existing || existing.score < result.score) {
                bestByHash.set(hash, result);
            }
        }
    }

    return [...bestByHash.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
}

/**
 * Gets the hashes of the items in the vector collection that match the search text
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string} collectionId - The collection ID
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string|string[]} searchText - The text or query text chunks to search for
 * @param {number} topK - The number of results to return
 * @param {number} threshold - The threshold for the search
 * @returns {Promise<{hashes: number[], metadata: object[]}>} - The metadata of the items that match the search text
 */
async function queryCollection(directories, collectionId, source, sourceSettings, searchText, topK, threshold) {
    const store = getIndex(directories, collectionId, source, sourceSettings);
    const vectors = await getQueryVectors(source, sourceSettings, searchText, directories);
    return withIndex(store, async () => {
        const result = await queryVectors(store, vectors, topK);
        const metadata = result.filter(x => x.score >= threshold).map(x => x.item.metadata);
        const hashes = result.map(x => Number(x.item.metadata.hash));
        return { metadata, hashes };
    });
}

/**
 * Queries multiple collections for the given search queries. Returns the overall top K results.
 * @param {import('../users.js').UserDirectoryList} directories - User directories
 * @param {string[]} collectionIds - The collection IDs to query
 * @param {string} source - The source of the vector
 * @param {Object} sourceSettings - Settings for the source, if it needs any
 * @param {string|string[]} searchText - The text or query text chunks to search for
 * @param {number} topK - The number of results to return
 * @param {number} threshold - The threshold for the search
 *
 * @returns {Promise<Record<string, { hashes: number[], metadata: object[] }>>} - The top K results from each collection
 */
async function multiQueryCollection(directories, collectionIds, source, sourceSettings, searchText, topK, threshold) {
    const vectors = await getQueryVectors(source, sourceSettings, searchText, directories);
    const results = [];

    for (const collectionId of collectionIds) {
        const store = getIndex(directories, collectionId, source, sourceSettings);
        const result = await withIndex(store, () => queryVectors(store, vectors, topK));
        results.push(...result.map(result => ({ collectionId, result })));
    }

    // Sort results by descending similarity, apply threshold, and take top K
    const sortedResults = results
        .sort((a, b) => b.result.score - a.result.score)
        .filter(x => x.result.score >= threshold)
        .slice(0, topK);

    /**
     * Group the results by collection ID
     * @type {Record<string, { hashes: number[], metadata: object[] }>}
     */
    const groupedResults = {};
    for (const result of sortedResults) {
        if (!groupedResults[result.collectionId]) {
            groupedResults[result.collectionId] = { hashes: [], metadata: [] };
        }

        groupedResults[result.collectionId].hashes.push(Number(result.result.item.metadata.hash));
        groupedResults[result.collectionId].metadata.push(result.result.item.metadata);
    }

    return groupedResults;
}

/**
 * Performs a request to regenerate the index if it is corrupted.
 * @param {import('express').Request} req Express request object
 * @param {import('express').Response} res Express response object
 * @param {Error} error Error object
 * @returns {Promise<any>} Promise
 */
async function regenerateCorruptedIndexErrorHandler(req, res, error) {
    if (error instanceof SyntaxError && !req.query.regenerated && req.body.collectionId) {
        try {
            const source = String(req.body.source);
            const index = getIndex(req.user.directories, String(req.body.collectionId), source, getSourceSettings(source, req));
            const deleted = await withPathLock(index.folderPath, async () => {
                // A provider can also throw SyntaxError, or another request may have repaired the index.
                const data = await fs.promises.readFile(path.join(index.folderPath, 'index.json'), 'utf8');
                try {
                    JSON.parse(data);
                    return false;
                } catch (parseError) {
                    if (!(parseError instanceof SyntaxError)) {
                        throw parseError;
                    }
                    console.warn(`Corrupted index detected at ${index.folderPath}, regenerating...`);
                    await index.deleteIndex();
                    return true;
                }
            });
            if (deleted) {
                return res.redirect(307, req.originalUrl + '?regenerated=true');
            }
        } catch (recoveryError) {
            console.error(recoveryError);
        }
    }

    console.error(error);
    return res.sendStatus(500);
}

/**
 * Normalizes the searchText request field to a list of non-empty query texts.
 * @param {unknown} searchText Search text or array of query text chunks
 * @returns {string[]} Non-empty query texts
 */
function getSearchTexts(searchText) {
    if (searchText === undefined || searchText === null) {
        return [];
    }
    const texts = Array.isArray(searchText) ? searchText : [searchText];
    return texts.map(x => String(x)).filter(x => x.length > 0);
}

export const router = express.Router();

router.post('/query', async (req, res) => {
    try {
        const searchTexts = getSearchTexts(req.body.searchText);
        if (!req.body.collectionId || searchTexts.length === 0) {
            return res.sendStatus(400);
        }

        const collectionId = String(req.body.collectionId);
        const searchText = searchTexts.length === 1 ? searchTexts[0] : searchTexts;
        const topK = Number(req.body.topK) || 10;
        const threshold = Number(req.body.threshold) || 0.0;
        const source = String(req.body.source) || 'transformers';
        const sourceSettings = getSourceSettings(source, req);

        const results = await queryCollection(req.user.directories, collectionId, source, sourceSettings, searchText, topK, threshold);
        return res.json(results);
    } catch (error) {
        return regenerateCorruptedIndexErrorHandler(req, res, error);
    }
});

router.post('/query-multi', async (req, res) => {
    try {
        const searchTexts = getSearchTexts(req.body.searchText);
        if (!Array.isArray(req.body.collectionIds) || searchTexts.length === 0) {
            return res.sendStatus(400);
        }

        const collectionIds = req.body.collectionIds.map(x => String(x));
        const searchText = searchTexts.length === 1 ? searchTexts[0] : searchTexts;
        const topK = Number(req.body.topK) || 10;
        const threshold = Number(req.body.threshold) || 0.0;
        const source = String(req.body.source) || 'transformers';
        const sourceSettings = getSourceSettings(source, req);

        const results = await multiQueryCollection(req.user.directories, collectionIds, source, sourceSettings, searchText, topK, threshold);
        return res.json(results);
    } catch (error) {
        return regenerateCorruptedIndexErrorHandler(req, res, error);
    }
});

router.post('/insert', async (req, res) => {
    try {
        if (!Array.isArray(req.body.items) || !req.body.collectionId) {
            return res.sendStatus(400);
        }

        const collectionId = String(req.body.collectionId);
        const items = req.body.items.map(x => ({ hash: x.hash, text: x.text, index: x.index }));
        const source = String(req.body.source) || 'transformers';
        const sourceSettings = getSourceSettings(source, req);

        await insertVectorItems(req.user.directories, collectionId, source, sourceSettings, items);
        return res.sendStatus(200);
    } catch (error) {
        return regenerateCorruptedIndexErrorHandler(req, res, error);
    }
});

router.post('/list', async (req, res) => {
    try {
        if (!req.body.collectionId) {
            return res.sendStatus(400);
        }

        const collectionId = String(req.body.collectionId);
        const source = String(req.body.source) || 'transformers';
        const sourceSettings = getSourceSettings(source, req);

        const hashes = await getSavedHashes(req.user.directories, collectionId, source, sourceSettings);
        return res.json(hashes);
    } catch (error) {
        return regenerateCorruptedIndexErrorHandler(req, res, error);
    }
});

router.post('/delete', async (req, res) => {
    try {
        if (!Array.isArray(req.body.hashes) || !req.body.collectionId) {
            return res.sendStatus(400);
        }

        const collectionId = String(req.body.collectionId);
        const hashes = req.body.hashes.map(x => Number(x));
        const source = String(req.body.source) || 'transformers';
        const sourceSettings = getSourceSettings(source, req);

        await deleteVectorItems(req.user.directories, collectionId, source, sourceSettings, hashes);
        return res.sendStatus(200);
    } catch (error) {
        return regenerateCorruptedIndexErrorHandler(req, res, error);
    }
});

router.post('/purge-all', async (req, res) => {
    try {
        for (const source of SOURCES) {
            const sourcePath = path.join(req.user.directories.vectors, sanitize(source));
            await withPathLock(sourcePath, async () => {
                if (fs.existsSync(sourcePath)) {
                    await fs.promises.rm(sourcePath, { recursive: true });
                    console.info(`Deleted vector source store at ${sourcePath}`);
                }
            });
        }

        return res.sendStatus(200);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.post('/purge', async (req, res) => {
    try {
        const collectionFolder = sanitizeFileName(String(req.body.collectionId ?? ''));
        if (!collectionFolder) {
            return res.sendStatus(400);
        }

        for (const source of SOURCES) {
            const sourcePath = path.join(req.user.directories.vectors, sanitize(source), collectionFolder);
            await withPathLock(sourcePath, async () => {
                if (fs.existsSync(sourcePath)) {
                    await fs.promises.rm(sourcePath, { recursive: true });
                    console.info(`Deleted vector index at ${sourcePath}`);
                }
            });
        }

        return res.sendStatus(200);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});
