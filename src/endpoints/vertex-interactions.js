import net from 'node:net';
import tls from 'node:tls';
import http2 from 'node:http2';
import process from 'node:process';
import util from 'node:util';
import fetch from 'node-fetch';

import {
    delay,
    getConfigValue,
    tryParse,
    uuidv4,
} from '../util.js';
import { calculateGoogleBudgetTokens } from '../prompt-converters.js';

const INTERACTIONS_API_VERSION = 'v1beta1';
const SUPPORTED_INTERACTIONS_REGIONS = new Set(['global', 'us', 'eu']);
const CONNECT_TIMEOUT_MS = 15000;
const PREFLIGHT_PING_TIMEOUT_MS = 6000;
const SHORT_REQUEST_TIMEOUT_MS = 30000;
const CREATE_REQUEST_TIMEOUT_MS = 60000;
const SSE_IDLE_CYCLE_MS = 45000;
const SSE_HEARTBEAT_MS = 15000;
const H2_PING_INTERVAL_MS = 25000;
const H2_MAX_PINGS_WITHOUT_DATA = 1;
const POLL_INITIAL_INTERVAL_MS = 2000;
const POLL_MAX_INTERVAL_MS = 3000;
const MAX_TOTAL_WAIT_MS = 45 * 60 * 1000; // 45 minutes safety cap
const MAX_SHORT_RETRIES = 6;
const MAX_CREATE_CONNECT_RETRIES = 3;

const INTERACTIONS_SAFETY_SETTINGS = [
    { type: 'harassment', threshold: 'off' },
    { type: 'hate_speech', threshold: 'off' },
    { type: 'sexually_explicit', threshold: 'off' },
    { type: 'dangerous_content', threshold: 'off' },
    { type: 'civic_integrity', threshold: 'off' },
];

/**
 * Checks whether the model identifier belongs to the Gemini 4 series.
 * @param {string} model Model identifier
 * @returns {boolean} True if Gemini 4 model
 */
export function isGemini4Model(model) {
    return typeof model === 'string' && /^gemini-(?:4|helium)(?:-|$)/.test(model);
}

/**
 * Checks whether the Vertex AI region supports the Interactions API.
 * @param {string} region Vertex AI region
 * @returns {boolean} True if supported
 */
export function isVertexInteractionsSupportedRegion(region) {
    return SUPPORTED_INTERACTIONS_REGIONS.has(region || 'global');
}

/**
 * Resolves the host and base path for the Vertex AI Interactions API.
 * @param {string} projectId GCP project ID
 * @param {string} region Vertex AI location ('global', 'us', 'eu')
 * @returns {{ host: string, basePath: string }} Host and base path
 */
export function getInteractionsEndpoint(projectId, region = 'global') {
    const normalizedRegion = region || 'global';
    const host = normalizedRegion === 'global'
        ? 'aiplatform.googleapis.com'
        : `aiplatform.${normalizedRegion}.rep.googleapis.com`;
    const basePath = `/${INTERACTIONS_API_VERSION}/projects/${projectId}/locations/${normalizedRegion}/interactions`;
    return { host, basePath };
}

/**
 * Parses a data URL into an Interactions API media content block.
 * @param {string} url Data URL string
 * @param {'image'|'video'|'audio'} mediaType Media type
 * @param {string} defaultMimeType Fallback MIME type
 * @returns {object|null} Content block or null if invalid
 */
function parseMediaDataUrl(url, mediaType, defaultMimeType) {
    if (typeof url !== 'string' || !url.startsWith('data:')) {
        return null;
    }
    const commaIdx = url.indexOf(',');
    if (commaIdx === -1) {
        return null;
    }
    const header = url.slice(0, commaIdx);
    const data = url.slice(commaIdx + 1);
    const mimeType = header.match(/data:([^;]+)/)?.[1] || defaultMimeType;
    return {
        type: mediaType,
        data,
        mime_type: mimeType,
    };
}

/**
 * Normalizes tool call arguments into a plain JSON object.
 * @param {any} rawArgs Raw tool arguments (JSON string or object)
 * @returns {object} Plain object suitable for Interactions API / Gemini functionCall
 */
function normalizeArgumentsObject(rawArgs) {
    if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
        return rawArgs;
    }
    if (typeof rawArgs === 'string') {
        const parsed = tryParse(rawArgs);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
        }
    }
    return {};
}

/**
 * Appends a user_input content list onto the steps array, merging with a preceding user_input step.
 * @param {object[]} steps Steps accumulator
 * @param {object[]} contentItems Content blocks to add
 */
function pushUserInputStep(steps, contentItems) {
    if (!contentItems.length) {
        return;
    }
    const lastStep = steps[steps.length - 1];
    if (lastStep && lastStep.type === 'user_input' && Array.isArray(lastStep.content)) {
        for (const item of contentItems) {
            if (item.type === 'text') {
                const existingText = lastStep.content.findLast(p => p.type === 'text');
                if (existingText) {
                    existingText.text += '\n\n' + item.text;
                    continue;
                }
            }
            lastStep.content.push(item);
        }
        return;
    }
    steps.push({
        type: 'user_input',
        content: contentItems,
    });
}

/**
 * Converts a SillyTavern OpenAI-format chat completion request into a Vertex AI Interactions API payload.
 * @param {object} options Conversion options
 * @param {object[]} options.messages ChatML messages array
 * @param {string} options.model Gemini 4 model identifier
 * @param {boolean} options.useSystemPrompt Whether leading system messages map to system_instruction
 * @param {object} options.names Prompt names helper ({ userName, charName, startsWithGroupName })
 * @param {object[]} [options.tools] OpenAI-format tools array
 * @param {any} [options.toolChoice] OpenAI-format tool_choice
 * @param {number} [options.maxOutputTokens] Maximum output tokens
 * @param {string[]} [options.stopSequences] Stop sequences
 * @param {number} [options.seed] Random seed
 * @param {string} [options.responseMimeType] Response MIME type
 * @param {object} [options.responseSchema] JSON response schema
 * @param {string} [options.reasoningEffort] Reasoning effort setting
 * @param {boolean} [options.includeReasoning] Whether to include thought summaries
 * @param {boolean} [options.enableWebSearch] Whether Google Search grounding is enabled
 * @param {boolean} [options.enableThoughtSignatures] Whether to replay stored thought signatures
 * @param {string} [options.promptPlaceholder] Placeholder text if messages are empty
 * @returns {{ payload: object, inputStepCount: number }} Interactions API payload and input step count
 */
export function convertToInteractionsPayload({
    messages,
    model,
    useSystemPrompt,
    names,
    tools = [],
    toolChoice = undefined,
    maxOutputTokens = undefined,
    stopSequences = undefined,
    seed = undefined,
    responseMimeType = undefined,
    responseSchema = undefined,
    reasoningEffort = 'auto',
    includeReasoning = true,
    enableWebSearch = false,
    enableThoughtSignatures = true,
    promptPlaceholder = '[Start a new chat]',
}) {
    const clonedMessages = structuredClone(Array.isArray(messages) ? messages : []);
    const sysPromptParts = [];

    if (useSystemPrompt) {
        while (clonedMessages.length > 1 && clonedMessages[0].role === 'system') {
            let text = typeof clonedMessages[0].content === 'string'
                ? clonedMessages[0].content
                : String(clonedMessages[0].content ?? '');
            if (clonedMessages[0].name === 'example_user') {
                if (names?.userName && !text.startsWith(`${names.userName}: `)) {
                    text = `${names.userName}: ${text}`;
                }
            } else if (clonedMessages[0].name === 'example_assistant') {
                if (names?.charName && !text.startsWith(`${names.charName}: `) && !names.startsWithGroupName?.(text)) {
                    text = `${names.charName}: ${text}`;
                }
            }
            if (text.length > 0) {
                sysPromptParts.push(text);
            }
            clonedMessages.shift();
        }
    }

    const steps = [];
    const toolNameMap = {};
    const seenCallIds = new Set();

    clonedMessages.forEach((message, index) => {
        const isLastMessage = index === clonedMessages.length - 1;
        const originalRole = message.role;
        const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
        const hasToolCallId = typeof message.tool_call_id === 'string' && message.tool_call_id.length > 0;

        // Normalize message.content to an array of typed parts
        let rawParts;
        if (Array.isArray(message.content)) {
            rawParts = message.content;
        } else if (hasToolCalls) {
            rawParts = [];
            if (typeof message.content === 'string' && message.content.length > 0) {
                rawParts.push({ type: 'text', text: message.content });
            }
            rawParts.push({ type: 'tool_calls', tool_calls: message.tool_calls });
        } else if (hasToolCallId) {
            rawParts = [{ type: 'tool_call_id', tool_call_id: message.tool_call_id, content: String(message.content ?? '') }];
        } else {
            rawParts = [{ type: 'text', text: String(message.content ?? '') }];
        }

        // Apply speaker name prefixes on text parts
        if (message.name && !hasToolCallId) {
            for (const part of rawParts) {
                if (part.type !== 'text' || typeof part.text !== 'string') {
                    continue;
                }
                if (message.name === 'example_user') {
                    if (names?.userName && !part.text.startsWith(`${names.userName}: `)) {
                        part.text = `${names.userName}: ${part.text}`;
                    }
                } else if (message.name === 'example_assistant') {
                    if (names?.charName && !part.text.startsWith(`${names.charName}: `) && !names.startsWithGroupName?.(part.text)) {
                        part.text = `${names.charName}: ${part.text}`;
                    }
                } else if (!part.text.startsWith(`${message.name}: `)) {
                    part.text = `${message.name}: ${part.text}`;
                }
            }
        }

        // Trailing assistant prefill is rejected by Gemini 4; fold into user_input without signature
        const treatAsUser = originalRole === 'user'
            || originalRole === 'system'
            || (originalRole === 'assistant' && isLastMessage && !hasToolCalls);

        if (originalRole === 'tool' || rawParts.some(p => p.type === 'tool_call_id')) {
            for (const part of rawParts) {
                if (part.type === 'tool_call_id') {
                    const callId = String(part.tool_call_id);
                    const name = toolNameMap[callId] ?? message.name ?? 'unknown';
                    if (!seenCallIds.has(callId)) {
                        seenCallIds.add(callId);
                        steps.push({
                            type: 'function_call',
                            id: callId,
                            name,
                            arguments: {},
                        });
                    }
                    steps.push({
                        type: 'function_result',
                        call_id: callId,
                        name,
                        result: typeof part.content === 'string' ? part.content : JSON.stringify(part.content ?? ''),
                    });
                } else if (part.type === 'text' && part.text) {
                    pushUserInputStep(steps, [{ type: 'text', text: part.text }]);
                }
            }
            return;
        }

        if (treatAsUser) {
            const userContent = [];
            for (const part of rawParts) {
                if (part.type === 'text') {
                    userContent.push({ type: 'text', text: String(part.text ?? '') });
                } else if (part.type === 'image_url') {
                    const media = parseMediaDataUrl(part.image_url?.url, 'image', 'image/png');
                    if (media) userContent.push(media);
                } else if (part.type === 'video_url') {
                    const media = parseMediaDataUrl(part.video_url?.url, 'video', 'video/mp4');
                    if (media) userContent.push(media);
                } else if (part.type === 'audio_url') {
                    const media = parseMediaDataUrl(part.audio_url?.url, 'audio', 'audio/mpeg');
                    if (media) userContent.push(media);
                }
            }
            pushUserInputStep(steps, userContent);
            return;
        }

        // Model turn (assistant): optional thought signature, text/media model_output, and/or function_call(s)
        const modelContent = [];
        const callSteps = [];
        let thoughtSignature = null;

        if (enableThoughtSignatures && typeof message.signature === 'string' && message.signature.length > 0 && message.signature !== 'skip_thought_signature_validator') {
            thoughtSignature = message.signature;
        }

        for (const part of rawParts) {
            if (part.type === 'text') {
                if (typeof part.text === 'string' && part.text.length > 0) {
                    modelContent.push({ type: 'text', text: part.text });
                }
            } else if (part.type === 'image_url') {
                const media = parseMediaDataUrl(part.image_url?.url, 'image', 'image/png');
                if (media) modelContent.push(media);
            } else if (part.type === 'video_url') {
                const media = parseMediaDataUrl(part.video_url?.url, 'video', 'video/mp4');
                if (media) modelContent.push(media);
            } else if (part.type === 'audio_url') {
                const media = parseMediaDataUrl(part.audio_url?.url, 'audio', 'audio/mpeg');
                if (media) modelContent.push(media);
            } else if (part.type === 'tool_calls' && Array.isArray(part.tool_calls)) {
                for (const toolCall of part.tool_calls) {
                    const callId = String(toolCall.id || uuidv4());
                    const fnName = toolCall.function?.name || 'unknown';
                    const fnArgs = normalizeArgumentsObject(toolCall.function?.arguments);
                    toolNameMap[callId] = fnName;
                    seenCallIds.add(callId);

                    if (enableThoughtSignatures && !thoughtSignature && typeof toolCall.signature === 'string' && toolCall.signature.length > 0 && toolCall.signature !== 'skip_thought_signature_validator') {
                        thoughtSignature = toolCall.signature;
                    }

                    callSteps.push({
                        type: 'function_call',
                        id: callId,
                        name: fnName,
                        arguments: fnArgs,
                    });
                }
            }
        }

        if (thoughtSignature) {
            steps.push({
                type: 'thought',
                signature: thoughtSignature,
            });
        }

        if (modelContent.length > 0) {
            steps.push({
                type: 'model_output',
                content: modelContent,
            });
        }

        for (const cs of callSteps) {
            steps.push(cs);
        }
    });

    if (steps.length === 0) {
        steps.push({
            type: 'user_input',
            content: [{ type: 'text', text: promptPlaceholder }],
        });
    }

    // Build tools array
    const interactionTools = [];
    let hasFunctionTools = false;
    if (Array.isArray(tools) && tools.length > 0) {
        const customTools = [];
        for (const tool of tools) {
            if (tool?.type === 'function' && tool.function) {
                const fn = structuredClone(tool.function);
                if (fn.parameters?.$schema) {
                    delete fn.parameters.$schema;
                }
                if (fn.parameters?.properties && Object.keys(fn.parameters.properties).length === 0) {
                    delete fn.parameters;
                }
                interactionTools.push({
                    type: 'function',
                    name: fn.name,
                    ...(fn.description ? { description: fn.description } : {}),
                    ...(fn.parameters ? { parameters: fn.parameters } : {}),
                });
                hasFunctionTools = true;
            } else if (tool?.type && tool[tool.type]) {
                customTools.push({ type: tool.type, ...tool[tool.type] });
            }
        }
        if (!hasFunctionTools && customTools.length > 0) {
            interactionTools.push(...customTools);
        }
    }

    if (enableWebSearch && !hasFunctionTools) {
        interactionTools.push({ type: 'google_search' });
    }

    // Build generation_config (omitting deprecated sampling params for Gemini 4)
    const generationConfig = {
        thinking_summaries: includeReasoning ? 'auto' : 'none',
    };

    if (Number.isFinite(maxOutputTokens) && maxOutputTokens > 0) {
        generationConfig.max_output_tokens = maxOutputTokens;
    }

    const thinkingLevel = calculateGoogleBudgetTokens(maxOutputTokens, reasoningEffort, model);
    if (typeof thinkingLevel === 'string' && thinkingLevel.length > 0) {
        generationConfig.thinking_level = thinkingLevel.toLowerCase();
    }

    if (Array.isArray(stopSequences) && stopSequences.length > 0) {
        generationConfig.stop_sequences = stopSequences;
    }

    if (seed !== undefined && seed !== null && Number.isFinite(Number(seed))) {
        generationConfig.seed = Number(seed);
    }

    if (hasFunctionTools && toolChoice !== undefined) {
        if (typeof toolChoice === 'string') {
            switch (toolChoice) {
                case 'none':
                    generationConfig.tool_choice = 'none';
                    break;
                case 'required':
                    generationConfig.tool_choice = 'any';
                    break;
                case 'auto':
                    generationConfig.tool_choice = 'auto';
                    break;
            }
        } else if (typeof toolChoice === 'object' && toolChoice?.function?.name) {
            generationConfig.tool_choice = {
                allowed_tools: {
                    mode: 'any',
                    tools: [toolChoice.function.name],
                },
            };
        }
    }

    const payload = {
        model,
        input: steps,
        safety_settings: INTERACTIONS_SAFETY_SETTINGS,
        generation_config: generationConfig,
        background: true,
        store: true,
    };

    if (sysPromptParts.length > 0) {
        payload.system_instruction = sysPromptParts.join('\n\n');
    }

    if (interactionTools.length > 0) {
        payload.tools = interactionTools;
    }

    if (responseMimeType) {
        payload.response_mime_type = responseMimeType;
    }

    if (responseSchema) {
        payload.response_format = responseSchema;
    }

    return {
        payload,
        inputStepCount: steps.length,
    };
}

/**
 * Extracts thoughts, text, media, thoughtSignature, and function calls from a completed Interaction object
 * and formats them into SillyTavern's standard Gemini responseContent structure.
 * @param {object} interaction Vertex AI Interaction resource
 * @param {number} inputStepCount Number of input steps originally submitted
 * @param {boolean} [includeReasoning=true] Whether thought parts should be included
 * @returns {{ responseContent: object, responseText: string, thoughtText: string, thoughtSignature: string, functionCallParts: object[], textParts: object[], inlineDataParts: object[] }}
 */
export function extractInteractionOutput(interaction, inputStepCount = 0, includeReasoning = true) {
    const allSteps = Array.isArray(interaction?.steps) ? interaction.steps : [];
    const startIndex = allSteps.length > inputStepCount ? inputStepCount : 0;
    const outputSteps = allSteps.slice(startIndex);

    const thoughtChunks = [];
    let thoughtSignature = '';
    const textParts = [];
    const inlineDataParts = [];
    const functionCallParts = [];

    for (const step of outputSteps) {
        if (!step || typeof step !== 'object') {
            continue;
        }
        if (step.type === 'thought') {
            if (typeof step.signature === 'string' && step.signature.length > 0) {
                thoughtSignature = step.signature;
            }
            if (Array.isArray(step.summary)) {
                for (const item of step.summary) {
                    if (typeof item?.text === 'string' && item.text.length > 0) {
                        thoughtChunks.push(item.text);
                    }
                }
            }
        } else if (step.type === 'model_output') {
            const content = Array.isArray(step.content) ? step.content : [];
            let stepText = '';
            const flushStepText = () => {
                if (stepText.length > 0) {
                    textParts.push({ text: stepText });
                    stepText = '';
                }
            };
            for (const item of content) {
                if (!item || typeof item !== 'object') {
                    continue;
                }
                if (item.type === 'text' && typeof item.text === 'string') {
                    stepText += item.text;
                } else if (item.data && item.mime_type) {
                    flushStepText();
                    inlineDataParts.push({
                        inlineData: {
                            mimeType: item.mime_type,
                            data: item.data,
                        },
                    });
                }
            }
            flushStepText();
        } else if (step.type === 'function_call') {
            const args = normalizeArgumentsObject(step.arguments);
            functionCallParts.push({
                functionCall: {
                    name: step.name || 'unknown',
                    args,
                },
            });
        }
    }

    if (thoughtSignature) {
        if (functionCallParts.length > 0) {
            functionCallParts[0].thoughtSignature = thoughtSignature;
        } else if (textParts.length > 0) {
            textParts[textParts.length - 1].thoughtSignature = thoughtSignature;
        }
    }

    const thoughtText = thoughtChunks.join('');
    const parts = [];
    if (includeReasoning && thoughtText.length > 0) {
        parts.push({ thought: true, text: thoughtText });
    }
    parts.push(...textParts, ...inlineDataParts, ...functionCallParts);

    const responseText = textParts.map(p => p.text).join('\n\n');
    const responseContent = {
        role: 'model',
        parts,
    };

    return {
        responseContent,
        responseText,
        thoughtText,
        thoughtSignature,
        functionCallParts,
        textParts,
        inlineDataParts,
    };
}

/**
 * Resolves whether a target host should use an HTTP proxy based on SillyTavern config and env.
 * @param {string} targetHost Target hostname
 * @returns {{ proxyUrl: URL|null, isHttpConnectProxy: boolean }} Proxy info
 */
function resolveProxyForHost(targetHost) {
    const configEnabled = getConfigValue('requestProxy.enabled', false, 'boolean');
    const rawUrl = configEnabled
        ? getConfigValue('requestProxy.url', '', 'string')
        : (process.env.all_proxy || process.env.https_proxy || process.env.HTTPS_PROXY || '');

    if (!rawUrl) {
        return { proxyUrl: null, isHttpConnectProxy: false };
    }

    const bypassList = configEnabled
        ? getConfigValue('requestProxy.bypass', [], 'array')
        : (process.env.no_proxy || process.env.NO_PROXY || '').split(',').map(s => s.trim()).filter(Boolean);

    if (Array.isArray(bypassList)) {
        const lowerHost = targetHost.toLowerCase();
        for (const entry of bypassList) {
            const pattern = String(entry || '').trim().toLowerCase();
            if (!pattern) continue;
            if (pattern === '*' || lowerHost === pattern || lowerHost.endsWith(`.${pattern}`) || (pattern.startsWith('.') && lowerHost.endsWith(pattern))) {
                return { proxyUrl: null, isHttpConnectProxy: false };
            }
        }
    }

    try {
        const parsed = new URL(rawUrl);
        return {
            proxyUrl: parsed,
            isHttpConnectProxy: parsed.protocol === 'http:',
        };
    } catch {
        return { proxyUrl: null, isHttpConnectProxy: false };
    }
}

const guardedEmitters = new WeakSet();

/**
 * Attaches a permanent no-op `'error'` listener to a socket or Http2Session once.
 * Prevents Node.js from crashing with an uncaught exception if late `'error'` events
 * fire (e.g. `Http2Session.onGoawayData` emitting `ERR_HTTP2_SESSION_ERROR` after
 * per-request cleanup removed its handler or during `close()`/`destroy()`).
 * @param {import('node:events').EventEmitter | null | undefined} emitter Target socket or session
 */
function attachLifetimeErrorGuard(emitter) {
    if (!emitter || typeof emitter.on !== 'function' || guardedEmitters.has(emitter)) {
        return;
    }
    guardedEmitters.add(emitter);
    emitter.on('error', () => { /* lifetime guard */ });
}

/**
 * Opens an HTTP/2 session to targetHost, tunneling via HTTP CONNECT proxy when configured.
 * @param {string} targetHost Target HTTPS hostname
 * @param {URL|null} proxyUrl Optional HTTP proxy URL
 * @returns {Promise<import('node:http2').ClientHttp2Session>} Connected HTTP/2 session
 */
async function openHttp2Session(targetHost, proxyUrl) {
    const tlsSock = await new Promise((resolve, reject) => {
        if (!proxyUrl) {
            const t = tls.connect({
                host: targetHost,
                port: 443,
                servername: targetHost,
                ALPNProtocols: ['h2'],
                autoSelectFamily: true,
            });
            attachLifetimeErrorGuard(t);
            t.setTimeout(CONNECT_TIMEOUT_MS);
            const onTimeout = () => {
                const err = new Error(`TLS connect timeout to ${targetHost}`);
                err.isPreSendConnectionError = true;
                t.off('error', onConnectErr);
                t.destroy();
                reject(err);
            };
            const onConnectErr = (err) => {
                t.off('timeout', onTimeout);
                err.isPreSendConnectionError = true;
                reject(err);
            };
            t.once('timeout', onTimeout);
            t.once('error', onConnectErr);
            t.once('secureConnect', () => {
                t.off('timeout', onTimeout);
                t.off('error', onConnectErr);
                t.setTimeout(0);
                resolve(t);
            });
            return;
        }

        const proxyHost = (proxyUrl.hostname || '127.0.0.1').replace(/^\[|\]$/g, '');
        const proxyPort = Number(proxyUrl.port || 80);
        const rawSock = net.connect({
            host: proxyHost,
            port: proxyPort,
            autoSelectFamily: true,
        });
        attachLifetimeErrorGuard(rawSock);
        rawSock.setTimeout(CONNECT_TIMEOUT_MS);

        let settled = false;
        const failPreSend = (err) => {
            if (settled) return;
            settled = true;
            err.isPreSendConnectionError = true;
            rawSock.off('data', onProxyData);
            rawSock.off('timeout', onProxyTimeout);
            rawSock.off('error', onProxyErr);
            rawSock.off('end', onProxyEnd);
            rawSock.destroy();
            reject(err);
        };

        const onProxyTimeout = () => failPreSend(new Error(`Proxy CONNECT timeout to ${proxyHost}:${proxyPort}`));
        const onProxyErr = (err) => failPreSend(err);
        const onProxyEnd = () => {
            if (!headerBuf.includes('\r\n\r\n')) {
                failPreSend(new Error('Proxy closed connection before CONNECT response'));
            }
        };

        rawSock.once('timeout', onProxyTimeout);
        rawSock.once('error', onProxyErr);
        rawSock.once('connect', () => {
            let connectReq = `CONNECT ${targetHost}:443 HTTP/1.1\r\nHost: ${targetHost}:443\r\nProxy-Connection: Keep-Alive\r\n`;
            if (proxyUrl.username || proxyUrl.password) {
                const auth = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
                connectReq += `Proxy-Authorization: Basic ${Buffer.from(auth).toString('base64')}\r\n`;
            }
            connectReq += '\r\n';
            rawSock.write(connectReq);
        });

        let headerBuf = '';
        const onProxyData = (chunk) => {
            headerBuf += chunk.toString('latin1');
            const endIdx = headerBuf.indexOf('\r\n\r\n');
            if (endIdx === -1) {
                return;
            }
            rawSock.off('data', onProxyData);
            rawSock.off('end', onProxyEnd);
            const firstLine = headerBuf.slice(0, headerBuf.indexOf('\r\n'));
            if (!/\s200(?:\s|$)/.test(firstLine)) {
                return failPreSend(new Error(`Proxy CONNECT rejected: ${firstLine}`));
            }
            const tlsSocket = tls.connect({
                socket: rawSock,
                servername: targetHost,
                ALPNProtocols: ['h2'],
            });
            attachLifetimeErrorGuard(tlsSocket);
            tlsSocket.setTimeout(CONNECT_TIMEOUT_MS);
            const onTlsTimeout = () => {
                if (settled) return;
                settled = true;
                const err = new Error(`TLS handshake timeout via proxy to ${targetHost}`);
                err.isPreSendConnectionError = true;
                tlsSocket.off('error', onTlsErr);
                rawSock.off('timeout', onProxyTimeout);
                rawSock.off('error', onProxyErr);
                tlsSocket.destroy();
                reject(err);
            };
            const onTlsErr = (err) => {
                if (settled) return;
                settled = true;
                tlsSocket.off('timeout', onTlsTimeout);
                rawSock.off('timeout', onProxyTimeout);
                rawSock.off('error', onProxyErr);
                err.isPreSendConnectionError = true;
                reject(err);
            };
            tlsSocket.once('timeout', onTlsTimeout);
            tlsSocket.once('error', onTlsErr);
            tlsSocket.once('secureConnect', () => {
                if (settled) return;
                settled = true;
                tlsSocket.off('timeout', onTlsTimeout);
                tlsSocket.off('error', onTlsErr);
                rawSock.off('timeout', onProxyTimeout);
                rawSock.off('error', onProxyErr);
                tlsSocket.setTimeout(0);
                rawSock.setTimeout(0);
                resolve(tlsSocket);
            });
        };
        rawSock.on('data', onProxyData);
        rawSock.once('end', onProxyEnd);
    });

    const client = http2.connect(`https://${targetHost}`, {
        createConnection: () => tlsSock,
    });
    attachLifetimeErrorGuard(client);

    // Verify end-to-end tunnel liveness with a single HTTP/2 PING before sending any HTTP request.
    // Catches blackholed proxy tunnels in seconds with zero risk of double-sending POST payloads.
    await new Promise((resolve, reject) => {
        let done = false;
        const fail = (err) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            client.off('error', onErr);
            client.off('goaway', onGoaway);
            err.isPreSendConnectionError = true;
            try { client.destroy(); } catch { /* ignore */ }
            reject(err);
        };
        const onErr = (err) => fail(err);
        const onGoaway = (errorCode) => {
            if (errorCode !== 0) {
                const err = new Error(`Session closed with error code ${errorCode}`);
                err.code = 'ERR_HTTP2_SESSION_ERROR';
                fail(err);
            }
        };
        const timer = setTimeout(() => fail(new Error(`HTTP/2 preflight PING timeout to ${targetHost}`)), PREFLIGHT_PING_TIMEOUT_MS);
        client.once('error', onErr);
        client.once('goaway', onGoaway);
        try {
            client.ping((err) => {
                if (done) return;
                if (err) {
                    return fail(err);
                }
                done = true;
                clearTimeout(timer);
                client.off('error', onErr);
                client.off('goaway', onGoaway);
                resolve();
            });
        } catch (err) {
            fail(err);
        }
    });

    return client;
}

/**
 * Executes a single short JSON HTTP request via HTTP/2 (for direct or HTTP proxy) or node-fetch (for SOCKS/PAC proxies).
 * Validates full response completion and UTF-8 decoding via Buffer.concat.
 * @param {object} options Request options
 * @param {string} options.host Target hostname
 * @param {string} options.path Request path with optional query string
 * @param {string} options.method HTTP method
 * @param {Record<string, string>} options.headers HTTP headers
 * @param {string|null} [options.body] Optional JSON request body string
 * @param {number} [options.timeoutMs] Per-attempt timeout in milliseconds
 * @param {AbortSignal} [options.abortSignal] Optional external abort signal
 * @param {typeof openHttp2Session} [options.openSession] Optional HTTP/2 session factory override for tests
 * @returns {Promise<{ status: number, text: string }>} Status and complete UTF-8 response text
 */
export async function performShortRequest({ host, path, method, headers, body = null, timeoutMs = SHORT_REQUEST_TIMEOUT_MS, abortSignal = null, openSession = openHttp2Session }) {
    if (abortSignal?.aborted) {
        const err = new Error('Request aborted by client');
        err.name = 'AbortError';
        throw err;
    }

    const { proxyUrl, isHttpConnectProxy } = openSession === openHttp2Session
        ? resolveProxyForHost(host)
        : { proxyUrl: null, isHttpConnectProxy: true };

    // Non-HTTP proxy (e.g., SOCKS5 / PAC): delegate to node-fetch using global ProxyAgent
    if (proxyUrl && !isHttpConnectProxy) {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(new Error(`Request timeout (${timeoutMs}ms)`)), timeoutMs);
        const onExternalAbort = () => ac.abort();
        abortSignal?.addEventListener('abort', onExternalAbort, { once: true });
        try {
            const res = await fetch(`https://${host}${path}`, {
                method,
                headers,
                ...(body !== null ? { body } : {}),
                signal: ac.signal,
            });
            const buf = Buffer.from(await res.arrayBuffer());
            return { status: res.status, text: buf.toString('utf8') };
        } catch (err) {
            if (/Client network socket disconnected before secure TLS|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(String(err?.message || err?.code || ''))) {
                err.isPreSendConnectionError = true;
            }
            throw err;
        } finally {
            clearTimeout(timer);
            abortSignal?.removeEventListener('abort', onExternalAbort);
        }
    }

    // Direct or HTTP CONNECT proxy: use HTTP/2 over TLS with strict completion check
    const client = await openSession(host, proxyUrl);
    attachLifetimeErrorGuard(client);
    let sessionErrored = false;
    try {
        return await new Promise((resolve, reject) => {
            let settled = false;
            const finishReject = (err) => {
                if (settled) return;
                settled = true;
                sessionErrored = true;
                cleanup();
                reject(err);
            };
            const finishResolve = (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(val);
            };

            const h2Headers = {
                ':method': method,
                ':path': path,
            };
            for (const [k, v] of Object.entries(headers)) {
                h2Headers[k.toLowerCase()] = v;
            }

            const req = client.request(h2Headers);
            let status = 0;
            const chunks = [];
            let endedCleanly = false;

            const timer = setTimeout(() => {
                try { req.close(); } catch { /* ignore */ }
                finishReject(new Error(`HTTP/2 request timeout (${timeoutMs}ms)`));
            }, timeoutMs);

            const onExternalAbort = () => {
                try { req.close(); } catch { /* ignore */ }
                const err = new Error('Request aborted by client');
                err.name = 'AbortError';
                finishReject(err);
            };
            abortSignal?.addEventListener('abort', onExternalAbort, { once: true });

            const onSessionError = (err) => finishReject(err);
            const onSessionGoaway = (errorCode) => {
                if (errorCode !== 0) {
                    const err = new Error(`Session closed with error code ${errorCode}`);
                    err.code = 'ERR_HTTP2_SESSION_ERROR';
                    finishReject(err);
                }
            };
            client.on('error', onSessionError);
            client.on('goaway', onSessionGoaway);

            const cleanup = () => {
                clearTimeout(timer);
                abortSignal?.removeEventListener('abort', onExternalAbort);
                client.off('error', onSessionError);
                client.off('goaway', onSessionGoaway);
            };

            req.on('response', (resHeaders) => {
                status = Number(resHeaders[':status'] || 0);
            });
            req.on('data', (chunk) => {
                chunks.push(Buffer.from(chunk));
            });
            req.on('end', () => {
                endedCleanly = true;
            });
            req.on('close', () => {
                if (!endedCleanly || req.rstCode !== 0 || status === 0) {
                    return finishReject(new Error(`Truncated HTTP/2 response (status=${status}, ended=${endedCleanly}, rst=${req.rstCode})`));
                }
                finishResolve({ status, text: Buffer.concat(chunks).toString('utf8') });
            });
            req.on('error', (err) => finishReject(err));

            if (body !== null) {
                req.end(body);
            } else {
                req.end();
            }
        });
    } finally {
        try {
            if (sessionErrored) {
                client.destroy();
            } else {
                client.close();
            }
        } catch { /* ignore */ }
    }
}

/**
 * Opens an SSE stream for GET /interactions/{id}?stream=true&alt=sse and invokes onFrame for each SSE frame.
 * Cycles gracefully on idle timeout or connection drop so the caller can poll/reconnect cleanly.
 * @param {object} options Stream options
 * @param {string} options.host Target hostname
 * @param {string} options.path SSE request path
 * @param {Record<string, string>} options.headers HTTP headers
 * @param {number} [options.idleCycleMs] Max silence before gracefully cycling the stream
 * @param {number} [options.pingIntervalMs] Idle threshold before sending a bounded HTTP/2 keepalive PING
 * @param {AbortSignal} [options.abortSignal] Client abort signal
 * @param {(frame: { event: string, id: string, data: string }) => void} options.onFrame Frame callback
 * @param {typeof openHttp2Session} [options.openSession] Optional HTTP/2 session factory override for tests
 * @returns {Promise<{ status: number, errorText?: string }>} Stream result
 */
export async function performSseStream({ host, path, headers, idleCycleMs = SSE_IDLE_CYCLE_MS, pingIntervalMs = H2_PING_INTERVAL_MS, abortSignal = null, onFrame, openSession = openHttp2Session }) {
    if (abortSignal?.aborted) {
        const err = new Error('Request aborted by client');
        err.name = 'AbortError';
        throw err;
    }

    const { proxyUrl, isHttpConnectProxy } = openSession === openHttp2Session
        ? resolveProxyForHost(host)
        : { proxyUrl: null, isHttpConnectProxy: true };

    const processSseBuffer = (state, textChunk) => {
        state.buf += textChunk;
        const frames = state.buf.split(/\r?\n\r?\n/);
        state.buf = frames.pop() ?? '';
        for (const frame of frames) {
            let event = '';
            let id = '';
            let data = '';
            for (const line of frame.split(/\r?\n/)) {
                if (line.startsWith('event:')) {
                    event = line.slice(6).trim();
                } else if (line.startsWith('id:')) {
                    id = line.slice(3).trim();
                } else if (line.startsWith('data:')) {
                    data += (data ? '\n' : '') + line.slice(5).trim();
                }
            }
            if (data) {
                onFrame({ event, id, data });
            }
        }
    };

    // Fallback to node-fetch for SOCKS/PAC proxies
    if (proxyUrl && !isHttpConnectProxy) {
        const ac = new AbortController();
        let idleTimer = setTimeout(() => ac.abort(new Error('SSE_IDLE_CYCLE')), idleCycleMs);
        const bumpIdle = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => ac.abort(new Error('SSE_IDLE_CYCLE')), idleCycleMs);
        };
        const onExternalAbort = () => ac.abort();
        abortSignal?.addEventListener('abort', onExternalAbort, { once: true });
        try {
            const res = await fetch(`https://${host}${path}`, {
                method: 'GET',
                headers,
                signal: ac.signal,
            });
            bumpIdle();
            if (!res.ok) {
                const errorText = await res.text();
                return { status: res.status, errorText };
            }
            const decoder = new TextDecoder('utf-8');
            const state = { buf: '' };
            for await (const chunk of res.body) {
                bumpIdle();
                processSseBuffer(state, decoder.decode(chunk, { stream: true }));
            }
            const tail = decoder.decode();
            if (tail) processSseBuffer(state, tail);
            if (state.buf.trim()) processSseBuffer(state, '\n\n');
            return { status: res.status };
        } finally {
            clearTimeout(idleTimer);
            abortSignal?.removeEventListener('abort', onExternalAbort);
        }
    }

    // Direct or HTTP CONNECT proxy: HTTP/2 with bounded keepalive PING (respects GFE
    // max_pings_without_data limits to avoid GOAWAY ENHANCE_YOUR_CALM / code 11) + idle cycle.
    const client = await openSession(host, proxyUrl);
    attachLifetimeErrorGuard(client);
    let lastDataAt = Date.now();
    let pingsWithoutData = 0;
    let sessionErrored = false;

    const pingCheckIntervalMs = Math.max(50, Math.min(pingIntervalMs, 10000));
    const pingTimer = setInterval(() => {
        if (client.closed || client.destroyed) {
            return;
        }
        if ((Date.now() - lastDataAt) < pingIntervalMs || pingsWithoutData >= H2_MAX_PINGS_WITHOUT_DATA) {
            return;
        }
        pingsWithoutData++;
        try {
            client.ping((err) => {
                if (err) {
                    sessionErrored = true;
                    try { client.destroy(); } catch { /* ignore */ }
                }
            });
        } catch {
            sessionErrored = true;
            try { client.destroy(); } catch { /* ignore */ }
        }
    }, pingCheckIntervalMs);

    try {
        return await new Promise((resolve, reject) => {
            let settled = false;
            const h2Headers = { ':method': 'GET', ':path': path };
            for (const [k, v] of Object.entries(headers)) {
                h2Headers[k.toLowerCase()] = v;
            }

            const req = client.request(h2Headers);
            let status = 0;
            const errorChunks = [];
            const decoder = new TextDecoder('utf-8');
            const sseState = { buf: '' };

            let idleTimer = setTimeout(() => {
                try { req.close(); } catch { /* ignore */ }
                finishReject(new Error('SSE_IDLE_CYCLE'));
            }, idleCycleMs);

            const bumpIdle = () => {
                lastDataAt = Date.now();
                pingsWithoutData = 0;
                clearTimeout(idleTimer);
                idleTimer = setTimeout(() => {
                    try { req.close(); } catch { /* ignore */ }
                    finishReject(new Error('SSE_IDLE_CYCLE'));
                }, idleCycleMs);
            };

            const onExternalAbort = () => {
                try { req.close(); } catch { /* ignore */ }
                const err = new Error('Request aborted by client');
                err.name = 'AbortError';
                finishReject(err);
            };
            abortSignal?.addEventListener('abort', onExternalAbort, { once: true });

            const onSessionError = (err) => finishReject(err);
            const onSessionGoaway = (errorCode) => {
                if (errorCode !== 0) {
                    const err = new Error(`Session closed with error code ${errorCode}`);
                    err.code = 'ERR_HTTP2_SESSION_ERROR';
                    finishReject(err);
                }
            };
            client.on('error', onSessionError);
            client.on('goaway', onSessionGoaway);

            const cleanup = () => {
                clearTimeout(idleTimer);
                abortSignal?.removeEventListener('abort', onExternalAbort);
                client.off('error', onSessionError);
                client.off('goaway', onSessionGoaway);
            };

            const finishReject = (err) => {
                if (settled) return;
                settled = true;
                sessionErrored = true;
                cleanup();
                reject(err);
            };
            const finishResolve = (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(val);
            };

            req.on('response', (resHeaders) => {
                status = Number(resHeaders[':status'] || 0);
                bumpIdle();
            });
            req.on('data', (chunk) => {
                bumpIdle();
                if (status !== 200) {
                    errorChunks.push(Buffer.from(chunk));
                    return;
                }
                processSseBuffer(sseState, decoder.decode(chunk, { stream: true }));
            });
            req.on('end', () => {
                if (status !== 200) {
                    return finishResolve({ status, errorText: Buffer.concat(errorChunks).toString('utf8') });
                }
                const tail = decoder.decode();
                if (tail) processSseBuffer(sseState, tail);
                if (sseState.buf.trim()) processSseBuffer(sseState, '\n\n');
                finishResolve({ status });
            });
            req.on('close', () => {
                if (!settled) {
                    finishReject(new Error(`SSE stream closed prematurely (status=${status}, rst=${req.rstCode})`));
                }
            });
            req.on('error', (err) => finishReject(err));
            req.end();
        });
    } finally {
        clearInterval(pingTimer);
        try {
            if (sessionErrored) {
                client.destroy();
            } else {
                client.close();
            }
        } catch { /* ignore */ }
    }
}

/**
 * Default transport implementation backed by HTTP/2 / node-fetch.
 */
const defaultTransport = {
    request: performShortRequest,
    stream: performSseStream,
};

/**
 * Writes a Gemini-compatible SSE data frame to an Express response.
 * @param {import('express').Response} response Express response
 * @param {object} data Payload object
 */
function writeGeminiSse(response, data) {
    if (!response.writableEnded) {
        response.write(`data: ${JSON.stringify(data)}\n\n`);
        if (typeof response.flush === 'function') {
            response.flush();
        }
    }
}

/**
 * Computes the unsent suffix when reconciling final full text against already streamed text.
 * @param {string} finalText Authoritative final text
 * @param {string} emittedText Text already emitted during streaming
 * @returns {string} Suffix still needing emission
 */
function getUnsentSuffix(finalText, emittedText) {
    if (!finalText) {
        return '';
    }
    if (!emittedText) {
        return finalText;
    }
    if (finalText.startsWith(emittedText)) {
        return finalText.slice(emittedText.length);
    }
    if (finalText.length > emittedText.length) {
        return finalText.slice(emittedText.length);
    }
    return '';
}

/**
 * Executes a Gemini 4 request on Vertex AI via the Interactions API (background=true, store=true),
 * providing full immunity against long-lived proxy/socket disconnects for both streaming and non-streaming modes.
 * @param {object} options Execution options
 * @param {import('express').Response} options.response Express response
 * @param {string} options.projectId GCP project ID
 * @param {string} options.region Vertex AI region ('global', 'us', 'eu')
 * @param {(forceRefresh?: boolean) => Promise<string>} options.getAuthHeader Resolves Authorization header
 * @param {object} options.payload Interactions API request body
 * @param {number} options.inputStepCount Number of input steps in payload.input
 * @param {boolean} options.stream Whether the client requested SSE streaming
 * @param {boolean} options.includeReasoning Whether reasoning/thoughts should be included
 * @param {AbortSignal} options.abortSignal Abort signal linked to client disconnect
 * @param {{ request: typeof performShortRequest, stream: typeof performSseStream }} [options.transport] Optional transport override for tests
 * @param {object} [options.timings] Optional timing overrides for tests
 * @returns {Promise<any>}
 */
export async function executeVertexInteraction({
    response,
    projectId,
    region,
    getAuthHeader,
    payload,
    inputStepCount,
    stream,
    includeReasoning,
    abortSignal,
    transport = defaultTransport,
    timings = {},
}) {
    const apiName = 'Google Vertex AI';
    const { host, basePath } = getInteractionsEndpoint(projectId, region);
    const pollInitialMs = timings.pollInitialMs ?? POLL_INITIAL_INTERVAL_MS;
    const pollMaxMs = timings.pollMaxMs ?? POLL_MAX_INTERVAL_MS;
    const sseIdleCycleMs = timings.sseIdleCycleMs ?? SSE_IDLE_CYCLE_MS;
    const sseHeartbeatMs = timings.sseHeartbeatMs ?? SSE_HEARTBEAT_MS;
    const maxTotalWaitMs = timings.maxTotalWaitMs ?? MAX_TOTAL_WAIT_MS;
    const shortRequestTimeoutMs = timings.shortRequestTimeoutMs ?? SHORT_REQUEST_TIMEOUT_MS;
    const createRequestTimeoutMs = timings.createRequestTimeoutMs ?? CREATE_REQUEST_TIMEOUT_MS;
    const retryBaseDelayMs = timings.retryBaseDelayMs ?? 800;

    const startedAt = Date.now();
    let currentAuthHeader = await getAuthHeader(false);

    const makeHeaders = () => ({
        'Content-Type': 'application/json',
        'Authorization': currentAuthHeader,
    });

    /**
     * Performs a retryable short request (for GET polling or POST cancel) with 401 refresh and JSON validation.
     * @param {string} method HTTP method
     * @param {string} path Request path
     * @param {string|null} body Optional JSON body
     * @param {object} opts Options
     * @param {boolean} [opts.expectJson=true] Whether to validate JSON parsing on HTTP 200
     * @param {number} [opts.maxRetries=MAX_SHORT_RETRIES] Maximum attempts
     * @param {boolean} [opts.ignoreAbort=false] Whether to ignore client abort (used for cancel cleanup)
     * @returns {Promise<{ status: number, text: string, json: any }>}
     */
    async function shortRequestWithRetry(method, path, body = null, { expectJson = true, maxRetries = MAX_SHORT_RETRIES, ignoreAbort = false } = {}) {
        let lastError = null;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            if (!ignoreAbort && abortSignal?.aborted) {
                const err = new Error('Request aborted by client');
                err.name = 'AbortError';
                throw err;
            }
            try {
                const res = await transport.request({
                    host,
                    path,
                    method,
                    headers: makeHeaders(),
                    body,
                    timeoutMs: shortRequestTimeoutMs,
                    abortSignal: ignoreAbort ? null : abortSignal,
                });

                if (res.status === 401 && attempt < maxRetries) {
                    currentAuthHeader = await getAuthHeader(true);
                    continue;
                }

                if (res.status >= 500 && attempt < maxRetries) {
                    lastError = new Error(`HTTP ${res.status}: ${res.text.slice(0, 200)}`);
                    await delay(Math.min(5000, retryBaseDelayMs * attempt));
                    continue;
                }

                let json = null;
                if (expectJson && (res.status === 200 || res.status === 201)) {
                    try {
                        json = JSON.parse(res.text);
                    } catch (parseErr) {
                        lastError = new Error(`Malformed JSON response: ${parseErr.message}`);
                        if (attempt < maxRetries) {
                            await delay(Math.min(5000, retryBaseDelayMs * attempt));
                            continue;
                        }
                        throw lastError;
                    }
                }

                return { status: res.status, text: res.text, json };
            } catch (err) {
                if (err?.name === 'AbortError') {
                    throw err;
                }
                lastError = err;
                console.warn(`${apiName} Interactions ${method} attempt ${attempt}/${maxRetries} failed: ${err.code || err.message}`);
                if (attempt < maxRetries) {
                    await delay(Math.min(5000, retryBaseDelayMs * attempt));
                }
            }
        }
        throw lastError || new Error(`${apiName} Interactions ${method} failed`);
    }

    // Step 1: Create background interaction (only retry on pre-send connection/TLS/preflight-PING errors or 401 to avoid duplicate billing)
    const bodyStr = JSON.stringify(payload);
    let createRes = null;
    for (let attempt = 1; attempt <= MAX_CREATE_CONNECT_RETRIES; attempt++) {
        try {
            const res = await transport.request({
                host,
                path: basePath,
                method: 'POST',
                headers: makeHeaders(),
                body: bodyStr,
                timeoutMs: createRequestTimeoutMs,
                abortSignal,
            });
            if (res.status === 401 && attempt < MAX_CREATE_CONNECT_RETRIES) {
                currentAuthHeader = await getAuthHeader(true);
                continue;
            }
            createRes = res;
            break;
        } catch (err) {
            if (err?.name === 'AbortError' || !err?.isPreSendConnectionError || attempt === MAX_CREATE_CONNECT_RETRIES) {
                throw err;
            }
            console.warn(`${apiName} Interactions create pre-send connection error (attempt ${attempt}/${MAX_CREATE_CONNECT_RETRIES}): ${err.message}`);
            await delay(retryBaseDelayMs * attempt);
        }
    }

    if (!createRes || (createRes.status !== 200 && createRes.status !== 201)) {
        const status = createRes?.status || 500;
        const errorText = createRes?.text || 'Failed to create Vertex AI interaction';
        console.warn(`${apiName} Interactions API returned error: ${status} ${errorText}`);
        if (stream) {
            response.statusCode = status === 401 ? 400 : status;
            return response.end(errorText, 'utf-8');
        }
        const errorJson = tryParse(errorText) ?? { error: true };
        return response.status(500).send(errorJson);
    }

    const created = JSON.parse(createRes.text);
    const interactionId = created.id;
    if (!interactionId) {
        throw new Error(`${apiName} Interactions API did not return an interaction ID`);
    }

    console.info(`${apiName} background interaction created: ${interactionId} (model=${payload.model}, stream=${stream})`);

    // Cancel background job on Vertex AI if user aborts generation
    let isFinished = false;
    const cancelInteraction = () => {
        if (isFinished) {
            return;
        }
        console.info(`${apiName} client disconnected; cancelling background interaction ${interactionId}`);
        shortRequestWithRetry('POST', `${basePath}/${interactionId}/cancel`, '{}', {
            expectJson: false,
            maxRetries: 2,
            ignoreAbort: true,
        }).catch((err) => {
            console.debug(`${apiName} failed to cancel interaction ${interactionId}: ${err.message}`);
        });
    };
    abortSignal?.addEventListener('abort', cancelInteraction, { once: true });

    const isTerminalStatus = (status) => ['completed', 'requires_action', 'incomplete', 'failed', 'cancelled', 'canceled'].includes(status);
    const isFailedOrCancelledStatus = (status) => ['failed', 'cancelled', 'canceled'].includes(status);

    try {
        if (!stream) {
            // Non-streaming mode: poll GET /interactions/{id} until terminal status
            let finalInteraction = created;
            let pollInterval = pollInitialMs;

            while (!isTerminalStatus(finalInteraction?.status)) {
                if (abortSignal?.aborted) {
                    return;
                }
                if (Date.now() - startedAt > maxTotalWaitMs) {
                    throw new Error(`${apiName} background interaction ${interactionId} timed out after ${Math.round(maxTotalWaitMs / 1000)}s`);
                }

                await delay(pollInterval);
                if (abortSignal?.aborted) {
                    return;
                }

                const pollRes = await shortRequestWithRetry('GET', `${basePath}/${interactionId}`, null, { expectJson: true });
                if (pollRes.status !== 200) {
                    console.warn(`${apiName} Interactions poll error: ${pollRes.status} ${pollRes.text}`);
                    const errorJson = tryParse(pollRes.text) ?? { error: true };
                    return response.status(500).send(errorJson);
                }

                finalInteraction = pollRes.json;
                pollInterval = Math.min(pollMaxMs, pollInterval + 250);
            }

            isFinished = true;

            if (isFailedOrCancelledStatus(finalInteraction.status)) {
                const message = finalInteraction?.error?.message || `${apiName} interaction ended with status: ${finalInteraction.status}`;
                console.warn(message, finalInteraction);
                return response.send({ error: { message } });
            }

            const extracted = extractInteractionOutput(finalInteraction, inputStepCount, includeReasoning);
            console.debug(`${apiName} interaction response:`, util.inspect(finalInteraction.usage || {}, { depth: 4, colors: true }));
            console.info(`${apiName} interaction ${interactionId} completed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (status=${finalInteraction.status}, tokens=${finalInteraction?.usage?.total_tokens ?? 'n/a'})`);

            const hasFunctionCall = extracted.functionCallParts.length > 0;
            const hasInlineData = extracted.inlineDataParts.length > 0;
            if (!extracted.responseText && !hasFunctionCall && !hasInlineData) {
                const message = finalInteraction.status === 'incomplete'
                    ? `${apiName} response incomplete: max_output_tokens was exhausted before producing output. Increase max_tokens or lower reasoning effort.`
                    : `${apiName} Candidate text empty`;
                console.warn(message, finalInteraction);
                return response.send({ error: { message } });
            }

            const reply = {
                choices: [{ message: { content: extracted.responseText } }],
                responseContent: extracted.responseContent,
            };
            return response.send(reply);
        }

        // Streaming mode: establish Express SSE response with periodic keep-alive comments,
        // stream live deltas from Vertex Interactions SSE with auto-reconnect + short-GET recovery.
        response.statusCode = 200;
        response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        // `no-transform` disables Express's global compression() middleware (Brotli/gzip),
        // which would otherwise buffer all SSE frames until response.end().
        response.setHeader('Cache-Control', 'no-cache, no-transform');
        response.setHeader('Connection', 'keep-alive');
        response.setHeader('X-Accel-Buffering', 'no');
        if (typeof response.flushHeaders === 'function') {
            response.flushHeaders();
        }

        const heartbeatTimer = setInterval(() => {
            if (!response.writableEnded && !abortSignal?.aborted) {
                response.write(': keep-alive\n\n');
                if (typeof response.flush === 'function') {
                    response.flush();
                }
            }
        }, sseHeartbeatMs);

        let lastEventId = '';
        const seenEventIds = new Set();
        let emittedThought = '';
        let emittedText = '';
        const stepTypesByIndex = new Map();
        let reconnects = 0;
        let finalInteraction = isTerminalStatus(created.status) ? created : null;

        try {
            while (!finalInteraction) {
                if (abortSignal?.aborted || response.writableEnded) {
                    return;
                }
                if (Date.now() - startedAt > maxTotalWaitMs) {
                    throw new Error(`${apiName} background interaction ${interactionId} timed out after ${Math.round(maxTotalWaitMs / 1000)}s`);
                }

                const sseQuery = lastEventId
                    ? `?stream=true&alt=sse&last_event_id=${encodeURIComponent(lastEventId)}`
                    : '?stream=true&alt=sse';

                let streamCompletedEvent = null;
                let streamUnauthorized = false;

                try {
                    const streamRes = await transport.stream({
                        host,
                        path: `${basePath}/${interactionId}${sseQuery}`,
                        headers: makeHeaders(),
                        idleCycleMs: sseIdleCycleMs,
                        abortSignal,
                        onFrame: ({ id, data }) => {
                            if (id) {
                                lastEventId = id;
                            }
                            if (!data || data === '[DONE]') {
                                return;
                            }
                            let obj;
                            try {
                                obj = JSON.parse(data);
                            } catch {
                                return;
                            }
                            if (obj.event_id) {
                                if (seenEventIds.has(obj.event_id)) {
                                    return;
                                }
                                seenEventIds.add(obj.event_id);
                                lastEventId = obj.event_id;
                            }
                            if (obj.event_type === 'step.start') {
                                stepTypesByIndex.set(obj.index, obj.step?.type || '');
                            } else if (obj.event_type === 'step.delta') {
                                const delta = obj.delta || {};
                                const stepType = stepTypesByIndex.get(obj.index);
                                if (includeReasoning && (delta.type === 'thought_summary' || stepType === 'thought') && typeof delta.content?.text === 'string' && delta.content.text.length > 0) {
                                    emittedThought += delta.content.text;
                                    writeGeminiSse(response, {
                                        candidates: [{
                                            content: {
                                                role: 'model',
                                                parts: [{ thought: true, text: delta.content.text }],
                                            },
                                        }],
                                    });
                                } else if ((delta.type === 'text' || stepType === 'model_output') && typeof delta.text === 'string' && delta.text.length > 0) {
                                    emittedText += delta.text;
                                    writeGeminiSse(response, {
                                        candidates: [{
                                            content: {
                                                role: 'model',
                                                parts: [{ text: delta.text }],
                                            },
                                        }],
                                    });
                                }
                            } else if (obj.event_type === 'interaction.completed' || obj.event_type === 'interaction.failed') {
                                streamCompletedEvent = obj.interaction || { status: obj.event_type === 'interaction.failed' ? 'failed' : 'completed' };
                            }
                        },
                    });

                    if (streamRes.status === 401) {
                        streamUnauthorized = true;
                    } else if (streamRes.status !== 200 && !streamCompletedEvent) {
                        console.warn(`${apiName} Interactions SSE returned ${streamRes.status}: ${streamRes.errorText?.slice(0, 300)}`);
                    }
                } catch (err) {
                    if (err?.name === 'AbortError') {
                        return;
                    }
                    if (err.message !== 'SSE_IDLE_CYCLE') {
                        console.warn(`${apiName} Interactions SSE interrupted (${err.code || err.message}); recovering via GET poll (reconnect #${reconnects + 1})`);
                    }
                }

                if (abortSignal?.aborted || response.writableEnded) {
                    return;
                }

                if (streamUnauthorized) {
                    currentAuthHeader = await getAuthHeader(true);
                }

                // Always verify status / fetch authoritative final JSON via short retryable GET
                const checkRes = await shortRequestWithRetry('GET', `${basePath}/${interactionId}`, null, { expectJson: true });
                if (checkRes.status === 200 && checkRes.json && isTerminalStatus(checkRes.json.status)) {
                    finalInteraction = checkRes.json;
                    break;
                }
                if (streamCompletedEvent && isTerminalStatus(streamCompletedEvent.status)) {
                    finalInteraction = checkRes.json || streamCompletedEvent;
                    break;
                }

                reconnects++;
                await delay(pollInitialMs);
            }

            isFinished = true;

            if (isFailedOrCancelledStatus(finalInteraction.status)) {
                const message = finalInteraction?.error?.message || `${apiName} interaction ended with status: ${finalInteraction.status}`;
                console.warn(message, finalInteraction);
                writeGeminiSse(response, { error: { message } });
                return response.end();
            }

            const extracted = extractInteractionOutput(finalInteraction, inputStepCount, includeReasoning);

            // Emit any unsent thought summary tail
            if (includeReasoning) {
                const unsentThought = getUnsentSuffix(extracted.thoughtText, emittedThought);
                if (unsentThought.length > 0) {
                    writeGeminiSse(response, {
                        candidates: [{
                            content: {
                                role: 'model',
                                parts: [{ thought: true, text: unsentThought }],
                            },
                        }],
                    });
                }
            }

            // Emit any unsent output text tail
            const unsentText = getUnsentSuffix(extracted.responseText, emittedText);
            if (unsentText.length > 0) {
                const textPart = { text: unsentText };
                if (extracted.thoughtSignature && extracted.functionCallParts.length === 0) {
                    textPart.thoughtSignature = extracted.thoughtSignature;
                }
                writeGeminiSse(response, {
                    candidates: [{
                        content: {
                            role: 'model',
                            parts: [textPart],
                        },
                    }],
                });
            } else if (extracted.thoughtSignature && extracted.functionCallParts.length === 0) {
                // Attach signature on a final empty-text part when all text was already streamed
                writeGeminiSse(response, {
                    candidates: [{
                        content: {
                            role: 'model',
                            parts: [{ text: '', thoughtSignature: extracted.thoughtSignature }],
                        },
                        finishReason: 'STOP',
                    }],
                });
            }

            // Emit inline media parts and functionCall parts (with thoughtSignature attached)
            const finalParts = [...extracted.inlineDataParts, ...extracted.functionCallParts];
            if (finalParts.length > 0) {
                writeGeminiSse(response, {
                    candidates: [{
                        content: {
                            role: 'model',
                            parts: finalParts,
                        },
                        finishReason: finalInteraction.status === 'incomplete' ? 'MAX_TOKENS' : 'STOP',
                    }],
                });
            } else if (finalInteraction.status === 'incomplete' && !extracted.responseText) {
                const message = `${apiName} response incomplete: max_output_tokens was exhausted before producing output. Increase max_tokens or lower reasoning effort.`;
                console.warn(message, finalInteraction);
                writeGeminiSse(response, { error: { message } });
            }

            console.info(`${apiName} streaming interaction ${interactionId} finished in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (status=${finalInteraction.status}, reconnects=${reconnects}, tokens=${finalInteraction?.usage?.total_tokens ?? 'n/a'})`);
            if (!response.writableEnded) {
                response.end();
            }
        } finally {
            clearInterval(heartbeatTimer);
        }
    } finally {
        abortSignal?.removeEventListener('abort', cancelInteraction);
    }
}
