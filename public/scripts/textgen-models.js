/**
 * Text Completion was removed, and with it the model lists of its server types.
 * The OpenRouter and NanoGPT provider helpers moved to model-providers.js; they are
 * re-exported here so extensions that import them from this module still load.
 * @deprecated Import from model-providers.js.
 */
export { syncNanoGptProvidersForModel, syncOpenRouterProvidersForModel, updateNanoGptProvidersWarning, updateOpenRouterProvidersWarning } from './model-providers.js';
