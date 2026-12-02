import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import express from 'express';
import { setConfigFilePath } from '../src/util.js';

const configKey = 'SILLYTAVERN_OPENAI_LOOSECUSTOMMODELCHECKS';
const originalConfig = process.env[configKey];

describe('Custom chat completion model checks', () => {
    let directory;
    let provider;
    let server;
    let providerUrl;
    let generateUrl;

    async function start(app) {
        const listener = app.listen(0, '127.0.0.1');
        await once(listener, 'listening');
        return listener;
    }

    beforeAll(async () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'st-custom-completion-'));
        const configPath = path.join(directory, 'config.yaml');
        fs.writeFileSync(configPath, '{}\n');
        setConfigFilePath(configPath);

        const upstream = express();
        upstream.use(express.json());
        upstream.post('/v1/chat/completions', (request, response) => response.json(request.body));
        provider = await start(upstream);
        providerUrl = 'http://127.0.0.1:' + provider.address().port + '/v1';

        const { router } = await import('../src/endpoints/backends/chat-completions.js');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { directories: { root: directory } };
            next();
        });
        app.use(router);
        server = await start(app);
        generateUrl = 'http://127.0.0.1:' + server.address().port + '/generate';
    });

    afterEach(() => {
        if (originalConfig === undefined) {
            delete process.env[configKey];
        } else {
            process.env[configKey] = originalConfig;
        }
    });

    afterAll(async () => {
        for (const listener of [server, provider]) {
            if (listener) await new Promise(resolve => listener.close(resolve));
        }
        if (directory) fs.rmSync(directory, { recursive: true, force: true });
    });

    async function generate(overrides = {}) {
        const response = await fetch(generateUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: 'custom',
                custom_url: providerUrl,
                model: 'custom/reasoner',
                messages: [{ role: 'user', content: 'Test message' }],
                reasoning_effort: 'low',
                verbosity: 'high',
                ...overrides,
            }),
        });
        expect(response.status).toBe(200);
        const received = await response.json();
        expect(received.model).toBe(overrides.model ?? 'custom/reasoner');
        return received;
    }

    test('omits unsupported model controls by default', async () => {
        delete process.env[configKey];
        const received = await generate();
        expect(received).not.toHaveProperty('reasoning_effort');
        expect(received).not.toHaveProperty('verbosity');
    });

    test('forwards explicitly selected controls for a Custom model when enabled', async () => {
        process.env[configKey] = 'true';
        await expect(generate()).resolves.toMatchObject({ reasoning_effort: 'low', verbosity: 'high' });
    });

    test('keeps explicit Custom body settings and leaves automatic values absent', async () => {
        process.env[configKey] = 'true';
        const received = await generate({ custom_include_body: 'reasoning_effort: high', verbosity: 'auto' });
        expect(received.reasoning_effort).toBe('high');
        expect(received).not.toHaveProperty('verbosity');
    });

    test('keeps the native OpenAI model checks with the flag enabled', async () => {
        process.env[configKey] = 'true';
        const received = await generate({ chat_completion_source: 'openai', reverse_proxy: providerUrl, model: 'gpt-4o' });
        expect(received).not.toHaveProperty('reasoning_effort');
        expect(received).not.toHaveProperty('verbosity');
    });
});
