import http2 from 'node:http2';
import { describe, test, expect, jest, beforeAll } from '@jest/globals';

jest.unstable_mockModule('../src/util.js', () => ({
    delay: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
    getConfigValue: jest.fn((_key, defaultValue) => defaultValue),
    tryParse: (str) => { try { return JSON.parse(str); } catch { return undefined; } },
    uuidv4: () => 'test-uuid-1234',
}));

/** @type {import('../src/endpoints/vertex-interactions.js')} */
let mod;
let convertToInteractionsPayload;
let extractInteractionOutput;
let executeVertexInteraction;
let getInteractionsEndpoint;
let isGemini4Model;
let isVertexInteractionsSupportedRegion;
let performShortRequest;
let performSseStream;

beforeAll(async () => {
    mod = await import('../src/endpoints/vertex-interactions.js');
    ({
        convertToInteractionsPayload,
        extractInteractionOutput,
        executeVertexInteraction,
        getInteractionsEndpoint,
        isGemini4Model,
        isVertexInteractionsSupportedRegion,
        performShortRequest,
        performSseStream,
    } = mod);
});

const names = {
    userName: 'Alice',
    charName: 'Bob',
    startsWithGroupName: () => false,
};

function createMockResponse() {
    const res = {
        statusCode: 200,
        headers: {},
        headersSent: false,
        writableEnded: false,
        body: null,
        chunks: [],
        flushCount: 0,
        status(code) {
            this.statusCode = code;
            return this;
        },
        setHeader(name, value) {
            this.headers[name.toLowerCase()] = value;
        },
        flushHeaders() {
            this.headersSent = true;
        },
        flush() {
            this.flushCount++;
        },
        write(chunk) {
            this.headersSent = true;
            this.chunks.push(String(chunk));
            return true;
        },
        send(payload) {
            this.headersSent = true;
            this.writableEnded = true;
            this.body = payload;
            return this;
        },
        end(chunk) {
            this.headersSent = true;
            if (chunk !== undefined) {
                this.chunks.push(String(chunk));
            }
            this.writableEnded = true;
            return this;
        },
    };
    return res;
}

describe('vertex-interactions helpers', () => {
    test('isGemini4Model identifies Gemini 4 family models', () => {
        expect(isGemini4Model('gemini-4-carbon')).toBe(true);
        expect(isGemini4Model('gemini-4-neon')).toBe(true);
        expect(isGemini4Model('gemini-4-hydrogen')).toBe(true);
        expect(isGemini4Model('gemini-4-argon')).toBe(true);
        expect(isGemini4Model('gemini-4-carbon-cyber-permissive')).toBe(true);
        expect(isGemini4Model('gemini-helium')).toBe(true);
        expect(isGemini4Model('gemini-3.8-flash')).toBe(false);
        expect(isGemini4Model('gemini-2.5-pro')).toBe(false);
        expect(isGemini4Model('')).toBe(false);
    });

    test('isVertexInteractionsSupportedRegion and getInteractionsEndpoint', () => {
        expect(isVertexInteractionsSupportedRegion('global')).toBe(true);
        expect(isVertexInteractionsSupportedRegion('us')).toBe(true);
        expect(isVertexInteractionsSupportedRegion('eu')).toBe(true);
        expect(isVertexInteractionsSupportedRegion('us-central1')).toBe(false);

        expect(getInteractionsEndpoint('my-proj', 'global')).toEqual({
            host: 'aiplatform.googleapis.com',
            basePath: '/v1beta1/projects/my-proj/locations/global/interactions',
        });
        expect(getInteractionsEndpoint('my-proj', 'us')).toEqual({
            host: 'aiplatform.us.rep.googleapis.com',
            basePath: '/v1beta1/projects/my-proj/locations/us/interactions',
        });
    });
});

describe('convertToInteractionsPayload', () => {
    test('converts system prompt, multi-turn tool calls/results, forced tool_choice, and thinking config for carbon', () => {
        const messages = [
            { role: 'system', content: 'You are a novelist.' },
            { role: 'user', content: 'Load scene and write chapter.' },
            {
                role: 'assistant',
                tool_calls: [{ id: 'call_12', signature: 'sig_abc', function: { name: 'load_context', arguments: '{"chapter":12}' } }],
            },
            { role: 'tool', tool_call_id: 'call_12', content: 'Huge scene context here.' },
        ];
        const tools = [
            {
                type: 'function',
                function: {
                    name: 'submit_chapter',
                    description: 'Submit chapter',
                    parameters: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { text: { type: 'string' } } },
                },
            },
        ];

        const { payload, inputStepCount } = convertToInteractionsPayload({
            messages,
            model: 'gemini-4-carbon',
            useSystemPrompt: true,
            names,
            tools,
            toolChoice: { type: 'function', function: { name: 'submit_chapter' } },
            maxOutputTokens: 32768,
            reasoningEffort: 'max',
            includeReasoning: true,
        });

        expect(inputStepCount).toBe(4);
        expect(payload.model).toBe('gemini-4-carbon');
        expect(payload.system_instruction).toBe('You are a novelist.');
        expect(payload.background).toBe(true);
        expect(payload.store).toBe(true);
        expect(payload.safety_settings).toHaveLength(5);
        expect(payload.input).toEqual([
            { type: 'user_input', content: [{ type: 'text', text: 'Load scene and write chapter.' }] },
            { type: 'thought', signature: 'sig_abc' },
            { type: 'function_call', id: 'call_12', name: 'load_context', arguments: { chapter: 12 } },
            { type: 'function_result', call_id: 'call_12', name: 'load_context', result: 'Huge scene context here.' },
        ]);
        expect(payload.tools).toEqual([
            {
                type: 'function',
                name: 'submit_chapter',
                description: 'Submit chapter',
                parameters: { type: 'object', properties: { text: { type: 'string' } } },
            },
        ]);
        expect(payload.generation_config).toEqual({
            thinking_summaries: 'auto',
            max_output_tokens: 32768,
            thinking_level: 'high',
            tool_choice: { allowed_tools: { mode: 'any', tools: ['submit_chapter'] } },
        });
    });

    test('uses xhigh thinking_level for neon/hydrogen max effort and omits deprecated sampling params', () => {
        const { payload } = convertToInteractionsPayload({
            messages: [{ role: 'user', content: 'Hello' }],
            model: 'gemini-4-neon',
            useSystemPrompt: false,
            names,
            maxOutputTokens: 8192,
            reasoningEffort: 'max',
            includeReasoning: false,
            enableWebSearch: true,
        });

        expect(payload.generation_config).toEqual({
            thinking_summaries: 'none',
            max_output_tokens: 8192,
            thinking_level: 'xhigh',
        });
        expect(payload.tools).toEqual([{ type: 'google_search' }]);
    });

    test('folds trailing assistant prefill into user_input without signature', () => {
        const { payload } = convertToInteractionsPayload({
            messages: [
                { role: 'user', content: 'Start' },
                { role: 'assistant', content: 'Prefill text', signature: 'should-be-dropped' },
            ],
            model: 'gemini-4-hydrogen',
            useSystemPrompt: false,
            names,
        });

        expect(payload.input).toEqual([
            { type: 'user_input', content: [{ type: 'text', text: 'Start\n\nPrefill text' }] },
        ]);
    });

    test('synthesizes matching function_call when an orphaned tool message appears', () => {
        const { payload } = convertToInteractionsPayload({
            messages: [
                { role: 'tool', tool_call_id: 'orphan_1', name: 'inject_ctx', content: 'Payload' },
            ],
            model: 'gemini-4-carbon',
            useSystemPrompt: false,
            names,
        });

        expect(payload.input).toEqual([
            { type: 'function_call', id: 'orphan_1', name: 'inject_ctx', arguments: {} },
            { type: 'function_result', call_id: 'orphan_1', name: 'inject_ctx', result: 'Payload' },
        ]);
    });

    test('converts multimodal data URLs cleanly', () => {
        const { payload } = convertToInteractionsPayload({
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: 'Inspect' },
                        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
                        { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,BBBB' } },
                    ],
                },
            ],
            model: 'gemini-4-neon',
            useSystemPrompt: false,
            names,
        });

        expect(payload.input).toEqual([
            {
                type: 'user_input',
                content: [
                    { type: 'text', text: 'Inspect' },
                    { type: 'image', data: 'AAAA', mime_type: 'image/png' },
                    { type: 'audio', data: 'BBBB', mime_type: 'audio/wav' },
                ],
            },
        ]);
    });
});

describe('extractInteractionOutput', () => {
    test('extracts thoughts, signature, and tool call into Gemini responseContent format', () => {
        const interaction = {
            status: 'requires_action',
            steps: [
                { type: 'user_input', content: [{ type: 'text', text: 'prompt' }] },
                { type: 'thought', signature: '', summary: [{ type: 'text', text: 'Step 1. ' }] },
                { type: 'thought', signature: 'real-sig-xyz', summary: [{ type: 'text', text: 'Step 2.' }] },
                { type: 'function_call', id: 'c1', name: 'submit_chapter', arguments: { title: 'Ch1', text: 'Hello' } },
            ],
        };

        const out = extractInteractionOutput(interaction, 1, true);
        expect(out.thoughtText).toBe('Step 1. Step 2.');
        expect(out.thoughtSignature).toBe('real-sig-xyz');
        expect(out.responseText).toBe('');
        expect(out.responseContent).toEqual({
            role: 'model',
            parts: [
                { thought: true, text: 'Step 1. Step 2.' },
                {
                    functionCall: { name: 'submit_chapter', args: { title: 'Ch1', text: 'Hello' } },
                    thoughtSignature: 'real-sig-xyz',
                },
            ],
        });
    });

    test('concatenates chunks within a single model_output step and attaches thoughtSignature to last text part', () => {
        const interaction = {
            status: 'completed',
            steps: [
                { type: 'user_input', content: [{ type: 'text', text: 'hi' }] },
                { type: 'thought', signature: 'sig-text', summary: [{ type: 'text', text: 'Thinking...' }] },
                { type: 'model_output', content: [{ type: 'text', text: 'Part 1' }, { type: 'text', text: ' continues' }] },
                { type: 'model_output', content: [{ type: 'text', text: 'Part 2' }] },
            ],
        };

        const out = extractInteractionOutput(interaction, 1, true);
        expect(out.responseText).toBe('Part 1 continues\n\nPart 2');
        expect(out.responseContent.parts).toEqual([
            { thought: true, text: 'Thinking...' },
            { text: 'Part 1 continues' },
            { text: 'Part 2', thoughtSignature: 'sig-text' },
        ]);
    });
});

describe('executeVertexInteraction', () => {
    test('non-streaming mode recovers from transient ECONNRESET and truncated JSON during polling', async () => {
        const res = createMockResponse();
        let getCalls = 0;

        const transport = {
            request: jest.fn(async ({ method, path }) => {
                if (method === 'POST' && path.endsWith('/interactions')) {
                    return { status: 200, text: JSON.stringify({ id: 'int_1', status: 'in_progress' }) };
                }
                if (method === 'GET' && path.endsWith('/interactions/int_1')) {
                    getCalls++;
                    if (getCalls === 1) {
                        const err = new Error('socket hang up');
                        err.code = 'ECONNRESET';
                        throw err;
                    }
                    if (getCalls === 2) {
                        return { status: 200, text: JSON.stringify({ id: 'int_1', status: 'in_progress' }) };
                    }
                    if (getCalls === 3) {
                        // Simulated truncated UTF-8 JSON chunk
                        return { status: 200, text: '{"id":"int_1","status":"requires_act' };
                    }
                    return {
                        status: 200,
                        text: JSON.stringify({
                            id: 'int_1',
                            status: 'requires_action',
                            usage: { total_tokens: 12000 },
                            steps: [
                                { type: 'user_input', content: [{ type: 'text', text: 'in' }] },
                                { type: 'thought', signature: 'sig_99', summary: [{ type: 'text', text: 'Deep thought' }] },
                                { type: 'function_call', id: 'fc_1', name: 'submit_chapter', arguments: { body: 'Long chapter narrative' } },
                            ],
                        }),
                    };
                }
                return { status: 404, text: '' };
            }),
            stream: jest.fn(),
        };

        await executeVertexInteraction({
            response: res,
            projectId: 'test-proj',
            region: 'global',
            getAuthHeader: async () => 'Bearer tok',
            payload: { model: 'gemini-4-carbon', input: [{ type: 'user_input', content: [{ type: 'text', text: 'in' }] }] },
            inputStepCount: 1,
            stream: false,
            includeReasoning: true,
            abortSignal: new AbortController().signal,
            transport,
            timings: { pollInitialMs: 5, pollMaxMs: 10, retryBaseDelayMs: 5 },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.responseContent.parts).toEqual([
            { thought: true, text: 'Deep thought' },
            { functionCall: { name: 'submit_chapter', args: { body: 'Long chapter narrative' } }, thoughtSignature: 'sig_99' },
        ]);
        expect(getCalls).toBe(4);
    });

    test('streaming mode survives mid-stream drop, reconnects with last_event_id, deduplicates thoughts, and emits tool call', async () => {
        const res = createMockResponse();
        let streamAttempt = 0;

        const transport = {
            request: jest.fn(async ({ method, path }) => {
                if (method === 'POST' && path.endsWith('/interactions')) {
                    return { status: 200, text: JSON.stringify({ id: 'int_stream', status: 'in_progress' }) };
                }
                if (method === 'GET' && path.endsWith('/interactions/int_stream')) {
                    if (streamAttempt === 1) {
                        return { status: 200, text: JSON.stringify({ id: 'int_stream', status: 'in_progress' }) };
                    }
                    return {
                        status: 200,
                        text: JSON.stringify({
                            id: 'int_stream',
                            status: 'requires_action',
                            usage: { total_tokens: 13500 },
                            steps: [
                                { type: 'user_input', content: [{ type: 'text', text: 'in' }] },
                                { type: 'thought', signature: 'sig_stream', summary: [{ type: 'text', text: 'Part A. Part B.' }] },
                                { type: 'function_call', id: 'fc_2', name: 'emit_story', arguments: { narrative: 'Done!' } },
                            ],
                        }),
                    };
                }
                return { status: 404, text: '' };
            }),
            stream: jest.fn(async ({ path, onFrame }) => {
                streamAttempt++;
                if (streamAttempt === 1) {
                    onFrame({ event: 'step.start', id: '', data: JSON.stringify({ index: 0, step: { type: 'thought' }, event_type: 'step.start' }) });
                    onFrame({ event: 'step.delta', id: '', data: JSON.stringify({ index: 0, delta: { type: 'thought_summary', content: { text: 'Part A. ' } }, event_id: 'evt_1', event_type: 'step.delta' }) });
                    const err = new Error('socket hang up');
                    err.code = 'ECONNRESET';
                    throw err;
                }
                expect(path).toContain('last_event_id=evt_1');
                // Replay evt_1 (should be deduplicated!) then emit new evt_2
                onFrame({ event: 'step.delta', id: '', data: JSON.stringify({ index: 0, delta: { type: 'thought_summary', content: { text: 'Part A. ' } }, event_id: 'evt_1', event_type: 'step.delta' }) });
                onFrame({ event: 'step.delta', id: '', data: JSON.stringify({ index: 0, delta: { type: 'thought_summary', content: { text: 'Part B.' } }, event_id: 'evt_2', event_type: 'step.delta' }) });
                onFrame({ event: 'interaction.completed', id: '', data: JSON.stringify({ interaction: { status: 'requires_action' }, event_type: 'interaction.completed' }) });
                return { status: 200 };
            }),
        };

        await executeVertexInteraction({
            response: res,
            projectId: 'test-proj',
            region: 'global',
            getAuthHeader: async () => 'Bearer tok',
            payload: { model: 'gemini-4-carbon', input: [{ type: 'user_input', content: [{ type: 'text', text: 'in' }] }] },
            inputStepCount: 1,
            stream: true,
            includeReasoning: true,
            abortSignal: new AbortController().signal,
            transport,
            timings: { pollInitialMs: 5, pollMaxMs: 10, sseHeartbeatMs: 60000, retryBaseDelayMs: 5 },
        });

        expect(res.headers['cache-control']).toContain('no-transform');
        expect(res.flushCount).toBeGreaterThanOrEqual(3);
        expect(res.writableEnded).toBe(true);
        const dataEvents = res.chunks
            .filter(c => c.startsWith('data: '))
            .map(c => JSON.parse(c.slice(6).trim()));

        const thoughts = dataEvents
            .flatMap(e => e.candidates?.[0]?.content?.parts || [])
            .filter(p => p.thought)
            .map(p => p.text)
            .join('');
        expect(thoughts).toBe('Part A. Part B.');

        const fcPart = dataEvents
            .flatMap(e => e.candidates?.[0]?.content?.parts || [])
            .find(p => p.functionCall);
        expect(fcPart).toEqual({
            functionCall: { name: 'emit_story', args: { narrative: 'Done!' } },
            thoughtSignature: 'sig_stream',
        });
    });

    test('client abort cancels the background interaction on Vertex AI', async () => {
        const res = createMockResponse();
        const ac = new AbortController();
        let cancelCalled = false;

        const transport = {
            request: jest.fn(async ({ method, path }) => {
                if (method === 'POST' && path.endsWith('/interactions')) {
                    return { status: 200, text: JSON.stringify({ id: 'int_cancel', status: 'in_progress' }) };
                }
                if (method === 'POST' && path.endsWith('/interactions/int_cancel/cancel')) {
                    cancelCalled = true;
                    return { status: 200, text: JSON.stringify({ id: 'int_cancel', status: 'cancelled' }) };
                }
                if (method === 'GET') {
                    ac.abort();
                    return { status: 200, text: JSON.stringify({ id: 'int_cancel', status: 'in_progress' }) };
                }
                return { status: 404, text: '' };
            }),
            stream: jest.fn(),
        };

        await executeVertexInteraction({
            response: res,
            projectId: 'test-proj',
            region: 'global',
            getAuthHeader: async () => 'Bearer tok',
            payload: { model: 'gemini-4-carbon', input: [] },
            inputStepCount: 0,
            stream: false,
            includeReasoning: true,
            abortSignal: ac.signal,
            transport,
            timings: { pollInitialMs: 5, pollMaxMs: 10, retryBaseDelayMs: 5 },
        });

        await new Promise(r => setTimeout(r, 20));
        expect(cancelCalled).toBe(true);
    });

    test('non-streaming mode treats incomplete status as terminal and reports exhaustion clearly when empty', async () => {
        const res = createMockResponse();
        const transport = {
            request: async ({ method, path }) => {
                if (method === 'POST' && path.endsWith('/interactions')) {
                    return { status: 200, text: JSON.stringify({ id: 'int_inc', status: 'in_progress' }) };
                }
                return {
                    status: 200,
                    text: JSON.stringify({
                        id: 'int_inc',
                        status: 'incomplete',
                        steps: [
                            { type: 'user_input', content: [{ type: 'text', text: 'in' }] },
                            { type: 'thought', signature: 'sig_inc', summary: [{ type: 'text', text: 'Ran out of tokens' }] },
                        ],
                    }),
                };
            },
            stream: jest.fn(),
        };

        await executeVertexInteraction({
            response: res,
            projectId: 'test-proj',
            region: 'global',
            getAuthHeader: async () => 'Bearer tok',
            payload: { model: 'gemini-4-carbon', input: [] },
            inputStepCount: 1,
            stream: false,
            includeReasoning: true,
            abortSignal: new AbortController().signal,
            transport,
            timings: { pollInitialMs: 5, pollMaxMs: 10, retryBaseDelayMs: 5 },
        });

        expect(res.body.error?.message).toContain('incomplete');
    });

    test('handles HTTP/2 GOAWAY(11 / ENHANCE_YOUR_CALM) without uncaughtException and bounds silent PINGs', async () => {
        const uncaught = [];
        const onUncaught = (err) => uncaught.push(err);
        process.on('uncaughtException', onUncaught);

        let pingCount = 0;
        const server = http2.createServer();
        server.on('session', (session) => {
            session.on('ping', () => { pingCount++; });
        });
        server.on('stream', (stream, headers) => {
            const reqPath = headers[':path'];
            const method = headers[':method'];
            if (method === 'POST' && reqPath.endsWith('/interactions')) {
                stream.respond({ ':status': 200, 'content-type': 'application/json' });
                stream.end(JSON.stringify({ id: 'int_goaway_11', status: 'in_progress' }));
                return;
            }
            if (method === 'GET' && reqPath.includes('/interactions/int_goaway_11?stream=true')) {
                stream.respond({ ':status': 200, 'content-type': 'text/event-stream' });
                stream.write(`event: step.delta\ndata: ${JSON.stringify({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Part A ' }, event_id: 'ev1' })}\n\n`);
                setTimeout(() => {
                    try { stream.session.goaway(11, 0, Buffer.from('too_many_pings')); } catch { /* ignore */ }
                }, 25);
                return;
            }
            if (method === 'GET' && reqPath.endsWith('/interactions/int_goaway_11')) {
                stream.respond({ ':status': 200, 'content-type': 'application/json' });
                stream.end(JSON.stringify({
                    id: 'int_goaway_11',
                    status: 'completed',
                    steps: [
                        { type: 'user_input', content: [{ type: 'text', text: 'hi' }] },
                        { type: 'model_output', content: [{ type: 'text', text: 'Part A Part B' }] },
                    ],
                }));
                return;
            }
            if (method === 'GET' && reqPath === '/sse-idle') {
                stream.respond({ ':status': 200, 'content-type': 'text/event-stream' });
                setTimeout(() => {
                    try { stream.end(); } catch { /* ignore */ }
                }, 260);
                return;
            }
            stream.respond({ ':status': 404 });
            stream.end();
        });

        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
        const openLocalH2 = async () => http2.connect(`http://127.0.0.1:${port}`);

        try {
            const res = createMockResponse();
            await executeVertexInteraction({
                response: res,
                projectId: 'test-proj',
                region: 'global',
                getAuthHeader: async () => 'Bearer tok',
                payload: {
                    model: 'gemini-4-carbon',
                    input: [{ type: 'user_input', content: [{ type: 'text', text: 'hi' }] }],
                    background: true,
                    store: true,
                },
                inputStepCount: 1,
                stream: true,
                includeReasoning: false,
                abortSignal: new AbortController().signal,
                transport: {
                    request: (opts) => performShortRequest({ ...opts, openSession: openLocalH2 }),
                    stream: (opts) => performSseStream({ ...opts, openSession: openLocalH2 }),
                },
                timings: { pollInitialMs: 10, pollMaxMs: 20, sseHeartbeatMs: 60000, retryBaseDelayMs: 10 },
            });

            await new Promise((resolve) => setTimeout(resolve, 120));
            expect(uncaught).toEqual([]);
            const texts = res.chunks
                .filter(c => c.startsWith('data: '))
                .map(c => JSON.parse(c.slice(6).trim()))
                .flatMap(e => e.candidates?.[0]?.content?.parts || [])
                .map(p => p.text || '')
                .join('');
            expect(texts).toBe('Part A Part B');

            pingCount = 0;
            const idleRes = await performSseStream({
                host: '127.0.0.1',
                path: '/sse-idle',
                headers: {},
                idleCycleMs: 2000,
                pingIntervalMs: 60,
                onFrame: () => {},
                openSession: openLocalH2,
            });
            expect(idleRes.status).toBe(200);
            expect(pingCount).toBe(1);
        } finally {
            process.off('uncaughtException', onUncaught);
            await new Promise((resolve) => server.close(resolve));
        }
    });
});
