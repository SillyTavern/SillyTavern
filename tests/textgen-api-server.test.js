/* eslint-disable playwright/no-standalone-expect -- Jest test.each is not recognized by the shared Playwright rule. */
import { describe, expect, jest, test } from '@jest/globals';

// Header lookup reads stored secrets and config, which these tests do not need.
jest.unstable_mockModule('../src/additional-headers.js', () => ({
    setAdditionalHeaders: jest.fn(),
}));

const { resolveApiServer } = await import('../src/endpoints/backends/text-completions.js');
const { isHttpsUrlOnDomain } = await import('../src/util.js');
const { TEXTGEN_TYPES } = await import('../src/constants.js');

describe('resolveApiServer', () => {
    test.each([
        [TEXTGEN_TYPES.TOGETHERAI, 'https://api.together.xyz'],
        [TEXTGEN_TYPES.INFERMATICAI, 'https://api.totalgpt.ai'],
        [TEXTGEN_TYPES.DREAMGEN, 'https://dreamgen.com'],
        [TEXTGEN_TYPES.OPENROUTER, 'https://openrouter.ai/api'],
        [TEXTGEN_TYPES.FEATHERLESS, 'https://api.featherless.ai/v1'],
    ])('%s always uses its official host', (apiType, officialServer) => {
        expect(resolveApiServer(apiType, 'http://127.0.0.1:5000')).toBe(officialServer);
        expect(resolveApiServer(apiType, undefined)).toBe(officialServer);
    });

    test('Mancer keeps a base URL on its own domain', () => {
        expect(resolveApiServer(TEXTGEN_TYPES.MANCER, 'https://neuro.mancer.tech')).toBe('https://neuro.mancer.tech');
        expect(resolveApiServer(TEXTGEN_TYPES.MANCER, 'https://mancer.tech/')).toBe('https://mancer.tech/');
    });

    test('Mancer rejects a base URL outside its domain', () => {
        expect(resolveApiServer(TEXTGEN_TYPES.MANCER, 'https://example.com')).toBeNull();
        expect(resolveApiServer(TEXTGEN_TYPES.MANCER, 'https://notmancer.tech')).toBeNull();
        expect(resolveApiServer(TEXTGEN_TYPES.MANCER, 'http://neuro.mancer.tech')).toBeNull();
        expect(resolveApiServer(TEXTGEN_TYPES.MANCER, '')).toBeNull();
    });

    test.each([
        TEXTGEN_TYPES.OOBA,
        TEXTGEN_TYPES.KOBOLDCPP,
        TEXTGEN_TYPES.LLAMACPP,
        TEXTGEN_TYPES.TABBY,
        TEXTGEN_TYPES.VLLM,
        TEXTGEN_TYPES.APHRODITE,
        TEXTGEN_TYPES.OLLAMA,
        TEXTGEN_TYPES.GENERIC,
        TEXTGEN_TYPES.HUGGINGFACE,
    ])('%s uses the requested URL', (apiType) => {
        expect(resolveApiServer(apiType, 'http://192.168.1.10:5000/v1')).toBe('http://192.168.1.10:5000/v1');
        expect(resolveApiServer(apiType, '')).toBeNull();
    });
});

describe('isHttpsUrlOnDomain', () => {
    const domains = ['bytedance.com', 'volces.com'];

    test('accepts HTTPS URLs on a listed domain or subdomain', () => {
        expect(isHttpsUrlOnDomain('https://openspeech.bytedance.com/api/v3/tts/unidirectional', domains)).toBe(true);
        expect(isHttpsUrlOnDomain('https://volces.com/path', domains)).toBe(true);
    });

    test('rejects other domains, other protocols and invalid input', () => {
        expect(isHttpsUrlOnDomain('https://bytedance.com.example.org', domains)).toBe(false);
        expect(isHttpsUrlOnDomain('https://notvolces.com', domains)).toBe(false);
        expect(isHttpsUrlOnDomain('http://openspeech.bytedance.com', domains)).toBe(false);
        expect(isHttpsUrlOnDomain('not a url', domains)).toBe(false);
        expect(isHttpsUrlOnDomain(undefined, domains)).toBe(false);
    });
});
