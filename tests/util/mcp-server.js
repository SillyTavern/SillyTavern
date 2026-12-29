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
export const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

// A quiet sound of a few samples
const SOUND = (() => {
    const sound = Buffer.alloc(44 + 800);
    sound.write('RIFF', 0);
    sound.writeUInt32LE(sound.length - 8, 4);
    sound.write('WAVEfmt ', 8);
    sound.writeUInt32LE(16, 16);
    sound.writeUInt16LE(1, 20);
    sound.writeUInt16LE(1, 22);
    sound.writeUInt32LE(8000, 24);
    sound.writeUInt32LE(8000, 28);
    sound.writeUInt16LE(1, 32);
    sound.writeUInt16LE(8, 34);
    sound.write('data', 36);
    sound.writeUInt32LE(800, 40);
    return sound.fill(128, 44).toString('base64');
})();

// A sound, and a file that is no text
const REPORT = {
    content: [
        { type: 'audio', mimeType: 'audio/wav', data: SOUND },
        { type: 'resource', resource: { uri: 'harbour://reports/tide%20report.pdf?page=1', mimeType: 'application/pdf', blob: Buffer.from('%PDF').toString('base64') } },
    ],
};

// Files that a result only links to. The last one has no type, like those of some servers.
const toBase64 = value => Buffer.from(value).toString('base64');
const PDF_PAGE = 'BT /F1 24 Tf 72 700 Td (The harbour closes at nine.) Tj ET';
const LINKED = {
    'harbour://logs/year': { mimeType: 'text/plain', text: `${'calm\n'.repeat(5000)}Storm in December.` },
    'harbour://rules.pdf': {
        mimeType: 'application/pdf',
        blob: toBase64(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${PDF_PAGE.length}>>stream
${PDF_PAGE}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`),
    },
    'harbour://chart.png': { mimeType: 'image/png', blob: PIXEL },
    'harbour://crew': { blob: toBase64('Ada, captain') },
};
const LINKS = { content: Object.entries(LINKED).map(([uri, { mimeType }]) => ({ type: 'resource_link', uri, name: uri.split('/').pop(), mimeType })) };

const FILE = { name: 'tides.txt', lines: 2 };

const text = value => ({ content: [{ type: 'text', text: String(value) }] });

// Tools with a page, see mcp.app. The second one is only for this page.
const APP_TOOLS = [
    { ...tool('board', { game: { type: 'string' } }), _meta: { ui: { resourceUri: 'ui://test/board' } } },
    { ...tool('move', { to: { type: 'string' } }), _meta: { ui: { visibility: ['app'] } } },
];

/**
 * Creates the part of the server that answers messages.
 * With a question, it also offers the tool "ask" that asks the user and returns the answer.
 * With an app, it also offers the tool "board" with this page, and the tool "move" for the page.
 * @returns {{seen: string[], cancelled: any[], question: object|null, app: {html: string, meta?: object}|null, icons: object[]|null, hasFiles: boolean, handle: (message: any, send: (message: any) => void) => Promise<any>}} Server
 */
export function createMcpServer() {
    const seen = [];
    const cancelled = [];
    const answers = new Map();
    const callTool = {
        ask: ({ message = mcp.question.message, delay = 0 }, send) => new Promise(resolve => {
            const id = `question-${randomUUID()}`;
            answers.set(id, result => resolve(text(JSON.stringify(result))));
            setTimeout(() => send({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { ...mcp.question, message } }), delay);
        }),
        echo: args => text(args.text),
        fail: () => ({ ...text('The harbour is closed.'), isError: true }),
        slow: () => new Promise(() => { }),
        environment: () => text(JSON.stringify({ token: process.env.TEST_TOKEN ?? null, other: process.env.ST_TEST_UNRELATED ?? null, args: process.argv.slice(2), cwd: process.cwd() })),
        'files.read': ({ repeated, report, links }) => links ? LINKS : report ? REPORT : ({ ...text(repeated ? JSON.stringify(FILE, null, 2) : 'file'), structuredContent: FILE }),
        board: args => ({ ...text('The board is open.'), structuredContent: { game: args.game, turn: 'white' }, _meta: { secret: 'only for the page' } }),
        move: args => text(`Moved to ${args.to}.`),
        map: () => ({ content: [{ type: 'image', mimeType: 'image/png', data: PIXEL }, { type: 'text', text: 'The harbour is north.' }] }),
    };
    const methods = {
        initialize: params => (mcp.capabilities = params.capabilities) && ({ protocolVersion: params.protocolVersion, capabilities: { tools: {}, ...((mcp.app || mcp.hasFiles) && { resources: {} }) }, serverInfo: { name: 'test', version: '1', ...(mcp.icons && { icons: mcp.icons }) } }),
        ping: () => ({}),
        'tools/list': params => params?.cursor ? { tools: PAGES[1] } : { tools: [...PAGES[0], ...(mcp.question ? [tool('ask')] : []), ...(mcp.app ? APP_TOOLS : [])], nextCursor: 'more' },
        'resources/read': ({ uri }) => LINKED[uri] ? { contents: [{ uri, ...LINKED[uri] }] } : ({ contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: mcp.app.html, _meta: { ui: mcp.app.meta ?? {} } }] }),
        'tools/call': (params, send) => callTool[params.name](params.arguments ?? {}, send),
    };

    const mcp = {
        seen,
        cancelled,
        question: null,
        app: null,
        icons: null,
        hasFiles: false,
        capabilities: null,
        handle: async ({ id, method, params, result }, send) => {
            if (!method) {
                answers.get(id)?.(result);
                return null;
            }
            seen.push(method === 'tools/call' ? `${method} ${params.name}` : method);
            if (method === 'notifications/cancelled') cancelled.push(params.requestId);
            if (id === undefined) return null;
            if (!methods[method]) return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } };
            return { jsonrpc: '2.0', id, result: await methods[method](params, send) };
        },
    };
    return mcp;
}

/**
 * Creates a server that is reached over HTTP.
 * @param {object} [options] How clients have to log in
 * @param {string} [options.key] Key the server asks for
 * @param {{accessTokens: Map<string, string[]>}} [options.login] Login server whose tokens are accepted, see mcp-login-server.js
 * @returns {http.Server & {mcp: ReturnType<typeof createMcpServer>, sessions: Set<string>, requests: {method: string, url: string, headers: object}[], redirectTo: string, loginUrl: string, neededScope: string, favicon: string}} Server
 */
export function createMcpHttpServer({ key = '', login = null } = {}) {
    const mcp = createMcpServer();
    const sessions = new Set();
    const requests = [];

    const server = http.createServer(async (request, response) => {
        requests.push({ method: request.method, url: request.url, headers: request.headers });
        const answer = (status, body = '') => response.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
        let body = '';
        for await (const chunk of request) body += chunk;

        if (server.favicon && request.url === '/favicon.ico') return response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(server.favicon, 'base64'));
        if (request.url === '/moved') return response.writeHead(307, { Location: server.redirectTo }).end();
        if (key && request.headers.authorization !== `Bearer ${key}`) return answer(401);
        if (login && !request.url.startsWith('/open')) {
            const metadata = '/.well-known/oauth-protected-resource';
            const origin = `http://${request.headers.host}`;
            if (request.url === metadata) return answer(200, JSON.stringify({ resource: `${origin}/`, authorization_servers: [server.loginUrl] }));
            const ask = (status, details) => response.setHeader('WWW-Authenticate', `Bearer resource_metadata="${origin}${metadata}"${details}`) && answer(status);
            const scopes = login.accessTokens.get((request.headers.authorization ?? '').slice('Bearer '.length));
            if (!scopes) return ask(401, '');
            if (server.neededScope && !scopes.includes(server.neededScope)) return ask(403, `, error="insufficient_scope", scope="${server.neededScope}"`);
        }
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

        // Answered as a stream, the way most servers do it.
        const send = event => {
            response.headersSent || response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            response.write(`event: message\ndata: ${JSON.stringify(event)}\n\n`);
        };
        const result = await mcp.handle(message, send);
        if (!result) return response.writeHead(202).end();
        send(result);
        response.end();
    });
    return Object.assign(server, { mcp, sessions, requests, redirectTo: '', loginUrl: '', neededScope: '', favicon: '' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv.includes('--broken')) {
        console.error(`Cannot start with ${process.env.TEST_TOKEN}`);
        process.exit(1);
    }
    const server = createMcpServer();
    readline.createInterface({ input: process.stdin }).on('line', async line => {
        const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
        const result = await server.handle(JSON.parse(line), send);
        if (result) send(result);
    }).on('close', () => process.exit(0));
}
