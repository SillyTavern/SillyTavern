import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

/**
 * A local server that speaks the System One protocol and understands nothing. It answers by a fixed rule.
 * Use it to test the connection, and to measure everything except the model: `node mock-server.js --port 8061`
 *
 * Its timing is made up: a fixed time, and more time for each 1000 input tokens. It says nothing about a real provider.
 */

const REQUEST_LIMIT = 64000;
const QUESTION_LIMIT = 32000;

const countTokens = value => Math.ceil(JSON.stringify(value).length / 4);

/**
 * Yes for every fifth place of the scale benchmark, and for every instruction with "YES" in it.
 * @param {any} question Question in the System One format
 * @returns {object} Answer
 */
function answer(question) {
    const text = String(question.instructions ?? '');
    if (question.type === 'choice') {
        const names = Object.keys(question.criteria);
        const rest = names.length > 1 ? 0.2 / (names.length - 1) : 0;
        return { type: 'choice', choice: names[0], confidence: 0.8, probabilities: Object.fromEntries(names.map((name, index) => [name, index ? rest : 1 - rest * (names.length - 1)])) };
    }
    if (question.type === 'score') {
        return { type: 'score', score: 1, confidence: 0.8 };
    }
    const isYes = text.includes('YES') || Number(text.match(/#(\d+)/)?.[1] ?? 1) % 5 === 0;
    return { type: 'noul', noul: isYes ? 0.93 : 0.04 };
}

/**
 * @param {object} [options] Options
 * @param {number} [options.port] Port. 0: any free one.
 * @param {number} [options.baseDelay] Time of each request in milliseconds
 * @param {number} [options.tokenDelay] More time for each 1000 input tokens, in milliseconds
 * @param {string} [options.key] Key to require
 * @returns {Promise<{url: string, requests: {tokens: number, questions: number, hasKey: boolean}[], close: () => Promise<void>}>} Running server
 */
export async function startMockServer({ port = 0, baseDelay = 60, tokenDelay = 4, key } = {}) {
    const requests = [];
    const server = createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const send = (status, body) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

        const { authorization } = request.headers;
        if (key && authorization !== `Bearer ${key}`) return send(401, { error: { message: 'Wrong key' } });
        let body;
        try {
            body = JSON.parse(Buffer.concat(chunks).toString());
        } catch {
            return send(400, { error: { message: 'Not JSON' } });
        }
        const questions = Object.entries(body.questions ?? {});
        if (!body.model || !body.state || !questions.length) return send(422, { error: { message: 'model, state and questions are required' } });

        const stateTokens = countTokens(body.state);
        const tokens = stateTokens + countTokens(body.questions);
        requests.push({ tokens, questions: questions.length, hasKey: Boolean(authorization) });
        if (tokens > REQUEST_LIMIT || questions.some(([, x]) => stateTokens + countTokens(x) > QUESTION_LIMIT)) {
            return send(400, { error: { code: 'max_tokens_exceeded', message: 'Too many tokens' } });
        }
        await new Promise(resolve => setTimeout(resolve, baseDelay + tokenDelay * tokens / 1000));
        send(200, { model: 'mock-1', answers: Object.fromEntries(questions.map(([name, x]) => [name, answer(x)])), usage: { input_tokens: tokens, output_tokens: 0 } });
    });
    await new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve()));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    return {
        url: `http://127.0.0.1:${address.port}/v1/systemone`,
        requests,
        close: () => new Promise(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const index = process.argv.indexOf('--port');
    const { url } = await startMockServer({ port: index === -1 ? 8061 : Number(process.argv[index + 1]) });
    console.log(`Mock decision server: ${url}`);
}
