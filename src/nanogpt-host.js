import { getConfigValue } from './util.js';

/** NanoGPT API origin. Selected once at module load; a server restart is required after changing the config. */
export const NANOGPT_HOST = getConfigValue('nanogpt.useDirectApi', false, 'boolean') ? 'https://api.nano-gpt.com' : 'https://nano-gpt.com';
