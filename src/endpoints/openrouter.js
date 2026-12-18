import express from 'express';
import fetch from 'node-fetch';
import mime from 'mime-types';
import { readSecret, SECRET_KEYS } from './secrets.js';
import { OPENROUTER_HEADERS } from '../constants.js';

export const router = express.Router();
const API_OPENROUTER = 'https://openrouter.ai/api/v1';

router.post('/models/providers', async (req, res) => {
    try {
        const { model } = req.body;
        const response = await fetch(`${API_OPENROUTER}/models/${model}/endpoints`, {
            method: 'GET',
            headers: {
                'Accept': 'application/json',
            },
        });

        if (!response.ok) {
            return res.json([]);
        }

        /** @type {any} */
        const data = await response.json();
        const endpoints = data?.data?.endpoints || [];
        const providerNames = endpoints.map(e => e.provider_name);

        return res.json(providerNames);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

/**
 * Fetches and filters models from OpenRouter API based on modality criteria.
 * @param {string} endpoint - The API endpoint to fetch from
 * @param {string} inputModality - Required input modality
 * @param {string} outputModality - Required output modality
 * @param {((model: any) => any) | null} [mapFn=null] - Optional mapping function to transform the results
 * @returns {Promise<any[]>} Filtered and/or mapped models
 */
async function fetchModelsByModality(endpoint, inputModality, outputModality, mapFn = null) {
    const response = await fetch(`${API_OPENROUTER}${endpoint}?output_modalities=${encodeURIComponent(outputModality)}`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
    });

    if (!response.ok) {
        console.warn('OpenRouter API request failed', response.statusText);
        return [];
    }

    /** @type {any} */
    const data = await response.json();

    if (!Array.isArray(data?.data)) {
        console.warn('OpenRouter API response was not an array');
        return [];
    }

    const filtered = data.data
        .filter(m => Array.isArray(m?.architecture?.input_modalities))
        .filter(m => m.architecture.input_modalities.includes(inputModality))
        .filter(m => Array.isArray(m?.architecture?.output_modalities))
        .filter(m => m.architecture.output_modalities.includes(outputModality))
        .sort((a, b) => a?.id && b?.id ? a.id.localeCompare(b.id) : 0);

    return typeof mapFn === 'function' ? filtered.map(mapFn) : filtered;
}

router.post('/models/multimodal', async (_req, res) => {
    try {
        const models = await fetchModelsByModality('/models', 'image', 'text', m => m.id);
        return res.json(models);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.post('/models/embedding', async (_req, res) => {
    try {
        const models = await fetchModelsByModality('/models', 'text', 'embeddings', m => ({ id: m.id, name: m.name }));
        return res.json(models);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.post('/models/image', async (_req, res) => {
    try {
        const response = await fetch(`${API_OPENROUTER}/images/models`, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
        });

        if (response.ok) {
            /** @type {any} */
            const data = await response.json();
            if (Array.isArray(data?.data) && data.data.length > 0) {
                const models = data.data
                    .map(m => ({ value: m.id, text: m.name || m.id }))
                    .sort((a, b) => a.text.localeCompare(b.text));
                return res.json(models);
            }
        }

        const models = await fetchModelsByModality('/models', 'text', 'image', m => ({ value: m.id, text: m.name || m.id }));
        return res.json(models);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.post('/credits', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.OPENROUTER);

        if (!key) {
            console.warn('OpenRouter API key not found');
            return res.sendStatus(400);
        }

        const response = await fetch(`${API_OPENROUTER}/credits`, {
            method: 'GET',
            headers: {
                'Accept': 'application/json',
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            console.warn('OpenRouter credits request failed', response.statusText);
            return res.sendStatus(500);
        }

        /** @type {any} */
        const data = await response.json();
        const totalCredits = data.data?.total_credits ?? 0;
        const totalUsage = data.data?.total_usage ?? 0;
        const remaining = totalCredits - totalUsage;

        return res.json({ remaining, total_credits: totalCredits, total_usage: totalUsage });
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.post('/image/generate', async (req, res) => {
    try {
        const key = readSecret(req.user.directories, SECRET_KEYS.OPENROUTER);

        if (!key) {
            console.warn('OpenRouter API key not found');
            return res.status(400).json({ error: 'OpenRouter API key not found' });
        }

        console.debug('OpenRouter image generation request', req.body);

        const { model, prompt } = req.body;

        if (!model || !prompt) {
            return res.status(400).json({ error: 'Model and prompt are required' });
        }

        const payload = {
            model: model,
            prompt: prompt,
        };

        if (req.body.aspect_ratio) {
            payload.aspect_ratio = req.body.aspect_ratio;
        }
        if (req.body.seed !== undefined && req.body.seed >= 0) {
            payload.seed = req.body.seed;
        }
        if (req.body.n) {
            payload.n = req.body.n;
        }

        let response = await fetch(`${API_OPENROUTER}/images`, {
            method: 'POST',
            headers: {
                ...OPENROUTER_HEADERS,
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${key}`,
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            let errText = await response.text();
            // If the model does not support an optional parameter (like seed or aspect_ratio), strip it and retry once
            try {
                const errJson = JSON.parse(errText);
                const errMsg = errJson?.error?.message || '';
                const match = /does not support:\s*([a-zA-Z0-9_]+)/i.exec(errMsg);
                if (match && match[1] && payload[match[1]] !== undefined) {
                    console.info(`OpenRouter: retrying without unsupported parameter "${match[1]}"`);
                    delete payload[match[1]];
                    response = await fetch(`${API_OPENROUTER}/images`, {
                        method: 'POST',
                        headers: {
                            ...OPENROUTER_HEADERS,
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${key}`,
                        },
                        body: JSON.stringify(payload),
                    });
                    if (!response.ok) {
                        errText = await response.text();
                    }
                }
            } catch {
                // Ignore parse errors, will handle below
            }

            if (!response.ok) {
                console.warn('OpenRouter image generation failed', errText);
                return res.status(response.status || 500).send(errText);
            }
        }

        /** @type {any} */
        const data = await response.json();
        const imgObj = Array.isArray(data?.data) ? data.data[0] : (Array.isArray(data?.images) ? data.images[0] : null);

        if (!imgObj) {
            console.warn('No image data found in OpenRouter response', data);
            return res.status(500).send('No image data returned from OpenRouter');
        }

        let base64Data;
        let format = 'png';

        if (imgObj.b64_json || imgObj.base64) {
            base64Data = imgObj.b64_json || imgObj.base64;
            if (imgObj.media_type) {
                format = mime.extension(imgObj.media_type) || 'png';
            }
        } else if (imgObj.url || imgObj.image_url?.url) {
            const imageUrl = imgObj.url || imgObj.image_url?.url;
            if (imageUrl.startsWith('data:')) {
                const [detectedMime, detectedB64] = /^data:(.*);base64,(.*)$/.exec(imageUrl)?.slice(1) || [];
                base64Data = detectedB64;
                if (detectedMime) format = mime.extension(detectedMime) || 'png';
            } else {
                const blobRes = await fetch(imageUrl);
                if (!blobRes.ok) throw new Error('Failed to fetch image URL');
                const contentType = blobRes.headers.get('content-type');
                if (contentType) format = mime.extension(contentType) || 'png';
                const buffer = await blobRes.arrayBuffer();
                base64Data = Buffer.from(buffer).toString('base64');
            }
        } else {
            console.warn('Unrecognized image format in OpenRouter response', imgObj);
            return res.status(500).send('Unrecognized image format in OpenRouter response');
        }

        const result = {
            format: format,
            image: base64Data,
        };

        return res.json(result);
    } catch (error) {
        console.error(error);
        return res.status(500).send(error instanceof Error ? error.message : 'Internal server error');
    }
});
