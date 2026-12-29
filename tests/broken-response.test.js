import http from 'node:http';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import express from 'express';
import nodeFetch from 'node-fetch';
import { forwardFetchResponse } from '../src/util.js';

const KEY = 'synthetic-key';

describe('a response that breaks off while it is forwarded', () => {
    let servers;
    let baseUrl;

    beforeAll(async () => {
        const listen = async server => {
            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            return `http://127.0.0.1:${server.address().port}`;
        };
        const provider = http.createServer((req, res) => {
            const [, type, text] = req.url.split('/').map(decodeURIComponent);
            res.writeHead(req.url.includes('failed') ? 500 : 200, { 'Content-Type': type });
            res.flushHeaders();
            text && res.write(text);
            setTimeout(() => res.destroy(), 50);
        });
        const providerUrl = await listen(provider);
        const app = http.createServer(express().use(async (req, res) => forwardFetchResponse(await nodeFetch(`${providerUrl}${req.url}`), res, {
            transformErrorText: req.url.includes('transform') ? text => text.replace('127.0.0.1', 'filtered') : undefined,
        })));
        baseUrl = await listen(app);
        servers = [provider, app];
    });

    afterAll(() => servers.forEach(server => server.close()));

    const get = (type, text = '', extra = '') => fetch(`${baseUrl}/${encodeURIComponent(type)}/${encodeURIComponent(text)}/${extra}?key=${KEY}`);

    test.each(['', 'failed'])('answers with the reason if no data arrived %s', async extra => {
        const response = await get('text/event-stream', '', extra);
        const body = await response.text();

        expect(response.status).toBe(502);
        expect(JSON.parse(body).error.message).toMatch(/^The connection to 127\.0\.0\.1:\d+ dropped before the full reply arrived\. Reason: /);
        expect(body).not.toContain(KEY);
    });

    test('adds the reason to an event stream', async () => {
        const body = await (await get('text/event-stream; charset=utf-8', 'data: {"text":"One"}\n\ndata: {"te')).text();

        expect(body).toMatch(/^data: \{"text":"One"\}\n\ndata: \{"te\nevent: connection_dropped\ndata: \{"error":\{"message":"The connection to .*\}\n\n$/);
        expect(body).not.toContain(KEY);
    });

    test.each(['', 'data: {}\n\n'])('applies the error filter before and after the first event: %p', async text => {
        const body = await (await get('text/event-stream', text, 'transform')).text();

        expect(body).toContain('The connection to filtered:');
        expect(body).not.toContain('127.0.0.1');
    });

    test('adds nothing to other data, such as audio', async () => {
        expect(await (await get('audio/mpeg', 'abc')).text()).toBe('abc');
    });
});
