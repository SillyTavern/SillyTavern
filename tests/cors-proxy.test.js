import { describe, expect, test } from '@jest/globals';
import { removePrivateHeaders } from '../src/middleware/corsProxy.js';

describe('CORS proxy headers', () => {
    test('removes cookies, basic auth and sign-in headers', () => {
        const headers = {
            'cookie': 'session=1',
            'authorization': 'Basic dXNlcjpwYXNz',
            'proxy-authorization': 'Basic cHJveHk6cGFzcw==',
            'remote-user': 'alice',
            'remote-email': 'alice@example.com',
            'x-authentik-username': 'alice',
            'x-csrf-token': 'token',
            'accept': 'application/json',
            'content-type': 'application/json',
        };

        removePrivateHeaders(headers);

        expect(headers).toEqual({ 'accept': 'application/json', 'content-type': 'application/json' });
    });

    test('keeps a key that an extension sends', () => {
        const headers = { 'authorization': 'Bearer sk-test', 'x-api-key': 'key' };

        removePrivateHeaders(headers);

        expect(headers).toEqual({ 'authorization': 'Bearer sk-test', 'x-api-key': 'key' });
    });
});
