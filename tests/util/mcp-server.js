import http from 'node:http';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

/*
 * A small MCP server for the tests, for the protocol from before 2026-07-28.
 * Started as a program it talks over stdin and stdout. createMcpHttpServer() offers the same over HTTP.
 */

const tool = (name, properties = {}) => ({ name, description: `Test tool ${name}`, inputSchema: { type: 'object', properties } });
// Two pages, so that a client has to ask again for the rest.
const PAGES = [
    [tool('echo', { text: { type: 'string' } }), tool('fail')],
    [tool('slow'), tool('environment'), tool('files.read'), tool('map')],
];

// A red image with a single pixel.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const FILE = { name: 'tides.txt', lines: 2 };

const text = value => ({ content: [{ type: 'text', text: String(value) }] });

/**
 * Creates the part of the server that answers messages.
 * @returns {{seen: string[], cancelled: any[], handle: (message: any) => Promise<any>}} Server
 */
export function createMcpServer() {
    const seen = [];
    const cancelled = [];
    const callTool = {
        echo: args => text(args.text),
        fail: () => ({ ...text('The harbour is closed.'), isError: true }),
        slow: () => new Promise(() => { }),
        environment: () => text(JSON.stringify({ token: process.env.TEST_TOKEN ?? null, other: process.env.ST_TEST_UNRELATED ?? null, args: process.argv.slice(2), cwd: process.cwd() })),
        'files.read': ({ repeated }) => ({ ...text(repeated ? JSON.stringify(FILE, null, 2) : 'file'), structuredContent: FILE }),
        map: () => ({ content: [{ type: 'image', mimeType: 'image/png', data: PIXEL }, { type: 'text', text: 'The harbour is north.' }] }),
    };
    const methods = {
        initialize: params => ({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }),
        ping: () => ({}),
        'tools/list': params => params?.cursor ? { tools: PAGES[1] } : { tools: PAGES[0], nextCursor: 'more' },
        'tools/call': params => callTool[params.name](params.arguments ?? {}),
    };

    return {
        seen,
        cancelled,
        handle: async ({ id, method, params }) => {
            seen.push(method === 'tools/call' ? `${method} ${params.name}` : method);
            if (method === 'notifications/cancelled') cancelled.push(params.requestId);
            if (id === undefined) return null;
            if (!methods[method]) return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } };
            return { jsonrpc: '2.0', id, result: await methods[method](params) };
        },
    };
}

/**
 * Creates a server that is reached over HTTP.
 * @param {{key?: string}} [options] Key the server asks for
 * @returns {http.Server & {mcp: ReturnType<typeof createMcpServer>, sessions: Set<string>, requests: {method: string, headers: object}[]}} Server
 */
export function createMcpHttpServer({ key = '' } = {}) {
    const mcp = createMcpServer();
    const sessions = new Set();
    const requests = [];

    const server = http.createServer(async (request, response) => {
        requests.push({ method: request.method, headers: request.headers });
        const answer = (status, body = '') => response.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
        let body = '';
        for await (const chunk of request) body += chunk;

        if (request.url === '/moved') return response.writeHead(307, { Location: server.redirectTo }).end();
        if (key && request.headers.authorization !== `Bearer ${key}`) return answer(401);
        if (request.url === '/endless') {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            const send = error => error || response.write(Buffer.alloc(1024 * 1024, ' '), send);
            return send();
        }
        if (request.url === '/leaky') return answer(500, `cannot handle ${request.headers.authorization}`);
        if (request.method === 'GET') return answer(405);

        const session = String(request.headers['mcp-session-id'] ?? '');
        if (request.method === 'DELETE') return answer(sessions.delete(session) ? 200 : 404);

        const message = JSON.parse(body);
        if (message.method === 'initialize') {
            const id = randomUUID();
            sessions.add(id);
            response.setHeader('Mcp-Session-Id', id);
        } else if (!session) {
            return answer(400, 'A session is needed.');
        } else if (!sessions.has(session)) {
            return answer(404, 'Unknown session.');
        }

        const result = await mcp.handle(message);
        if (!result) return response.writeHead(202).end();
        // Answered as a stream, the way most servers do it.
        response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`event: message\ndata: ${JSON.stringify(result)}\n\n`);
    });
    return Object.assign(server, { mcp, sessions, requests, redirectTo: '' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv.includes('--broken')) {
        console.error(`Cannot start with ${process.env.TEST_TOKEN}`);
        process.exit(1);
    }
    const server = createMcpServer();
    readline.createInterface({ input: process.stdin }).on('line', async line => {
        const result = await server.handle(JSON.parse(line));
        if (result) process.stdout.write(`${JSON.stringify(result)}\n`);
    }).on('close', () => process.exit(0));
}
