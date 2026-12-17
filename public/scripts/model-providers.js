import { getRequestHeaders } from '../script.js';
import { isMobile } from './RossAscends-mods.js';
import { t } from './i18n.js';

/**
 * List of OpenRouter providers.
 * @type {string[]}
 */
const OPENROUTER_PROVIDERS = [
    // Providers endpoint: https://openrouter.ai/api/v1/providers
    // The list should resemble the sidebar from https://openrouter.ai/models
    // Their docs no longer displays the list, which had "super dead" ones at top, thankfully gone from /v1/providers
    'AI21',
    'AionLabs',
    'Alibaba',
    'AkashML',
    'Amazon Bedrock',
    'Amazon Nova',
    'Ambient',
    'Anthropic',
    'Arcee AI',
    'AtlasCloud',
    'Avian',
    'Azure',
    'Baidu',
    'BaseTen',
    'Black Forest Labs',
    'Cerebras',
    'Chutes',
    'Cirrascale',
    'Clarifai',
    'Cloudflare',
    'Cohere',
    'Crucible',
    'Crusoe',
    'DeepInfra',
    'DeepSeek',
    'DekaLLM',
    'FakeProvider',
    'Featherless',
    'Fireworks',
    'Friendli',
    'GMICloud',
    'Google',
    'Google AI Studio',
    'Groq',
    'Hyperbolic',
    'Inception',
    'Inceptron',
    'InferenceNet',
    'Infermatic',
    'Inflection',
    'Io Net',
    'Ionstream',
    'Liquid',
    'Mancer 2',
    'Mara',
    'Minimax',
    'Mistral',
    'ModelRun',
    'Modular',
    'Moonshot AI',
    'Morph',
    'NCompass',
    'Nebius',
    'Nex AGI',
    'NextBit',
    'Novita',
    'Nvidia',
    'OpenAI',
    'OpenInference',
    'Parasail',
    'Perceptron',
    'Perplexity',
    'Phala',
    'Poolside',
    'Recraft',
    'Reka',
    'Relace',
    'SambaNova',
    'Seed',
    'SiliconFlow',
    'Sourceful',
    'Stealth',
    'StepFun',
    'StreamLake',
    'Switchpoint',
    'Together',
    'Upstage',
    'Venice',
    'WandB',
    'xAI',
    'Xiaomi',
    'Z.AI',
];

/**
 * List of NanoGPT providers.
 * Providers endpoint: https://nano-gpt.com/api/models/providers
 * @type {{id: string, label: string}[]}
 */
const NANOGPT_PROVIDERS = [
    {
        'id': 'akash',
        'label': 'Akash',
    },
    {
        'id': 'alibaba',
        'label': 'Alibaba',
    },
    {
        'id': 'ambient',
        'label': 'Ambient',
    },
    {
        'id': 'arliai',
        'label': 'ArliAI',
    },
    {
        'id': 'atlascloud',
        'label': 'AtlasCloud',
    },
    {
        'id': 'azure',
        'label': 'Azure',
    },
    {
        'id': 'awsbedrock',
        'label': 'Amazon Bedrock',
    },
    {
        'id': 'baidu',
        'label': 'Baidu',
    },
    {
        'id': 'baseten',
        'label': 'BaseTen',
    },
    {
        'id': 'cerebras',
        'label': 'Cerebras',
    },
    {
        'id': 'chutes',
        'label': 'Chutes',
    },
    {
        'id': 'clarifai',
        'label': 'Clarifai',
    },
    {
        'id': 'cloudflare',
        'label': 'Cloudflare',
    },
    {
        'id': 'crusoe',
        'label': 'Crusoe',
    },
    {
        'id': 'dekallm',
        'label': 'DekaLLM',
    },
    {
        'id': 'deepinfra',
        'label': 'DeepInfra',
    },
    {
        'id': 'deepseek',
        'label': 'DeepSeek',
    },
    {
        'id': 'fireworks',
        'label': 'Fireworks',
    },
    {
        'id': 'friendli',
        'label': 'Friendli',
    },
    {
        'id': 'gmicloud',
        'label': 'GMICloud',
    },
    {
        'id': 'lilac',
        'label': 'Lilac',
    },
    {
        'id': 'google',
        'label': 'Google',
    },
    {
        'id': 'groq',
        'label': 'Groq',
    },
    {
        'id': 'hyperbolic',
        'label': 'Hyperbolic',
    },
    {
        'id': 'ionet',
        'label': 'io.net',
    },
    {
        'id': 'inceptron',
        'label': 'Inceptron',
    },
    {
        'id': 'mancer',
        'label': 'Mancer',
    },
    {
        'id': 'mara',
        'label': 'Mara',
    },
    {
        'id': 'meganova',
        'label': 'MegaNova',
    },
    {
        'id': 'minimax',
        'label': 'MiniMax',
    },
    {
        'id': 'modelrun',
        'label': 'ModelRun',
    },
    {
        'id': 'moonshot',
        'label': 'Moonshot',
    },
    {
        'id': 'morph',
        'label': 'Morph',
    },
    {
        'id': 'ncompass',
        'label': 'NCompass',
    },
    {
        'id': 'nebius',
        'label': 'Nebius',
    },
    {
        'id': 'neuralwatt',
        'label': 'NeuralWatt',
    },
    {
        'id': 'tensorix',
        'label': 'Tensorix',
    },
    {
        'id': 'nextbit',
        'label': 'NextBit',
    },
    {
        'id': 'novita',
        'label': 'Novita',
    },
    {
        'id': 'parasail',
        'label': 'Parasail',
    },
    {
        'id': 'phala',
        'label': 'Phala',
    },
    {
        'id': 'redpill',
        'label': 'Redpill',
    },
    {
        'id': 'sambanova',
        'label': 'SambaNova',
    },
    {
        'id': 'sambanova-high-throughput',
        'label': 'SambaNova (High Throughput)',
    },
    {
        'id': 'siliconflow',
        'label': 'SiliconFlow',
    },
    {
        'id': 'streamlake',
        'label': 'StreamLake',
    },
    {
        'id': 'tinfoil',
        'label': 'Tinfoil',
    },
    {
        'id': 'together',
        'label': 'Together',
    },
    {
        'id': 'uomi',
        'label': 'UOMI',
    },
    {
        'id': 'venice',
        'label': 'Venice',
    },
    {
        'id': 'wafer',
        'label': 'Wafer',
    },
    {
        'id': 'wandb',
        'label': 'Weights & Biases',
    },
    {
        'id': 'xiaomi',
        'label': 'Xiaomi',
    },
    {
        'id': 'zai',
        'label': 'Z.AI',
    },
];

const OPENROUTER_PROVIDER_WARNING_SELECTORS = {
    '#openrouter_providers_text': {
        fallbackSelector: '#openrouter_allow_fallbacks_textgenerationwebui',
        warningSelector: '#openrouter_provider_warning_text',
    },
    '#openrouter_providers_chat': {
        fallbackSelector: '#openrouter_allow_fallbacks',
        warningSelector: '#openrouter_provider_warning_chat',
    },
};

export function updateOpenRouterProvidersWarning(providersSelector) {
    const $providers = $(providersSelector);

    const warningSelectors = OPENROUTER_PROVIDER_WARNING_SELECTORS[providersSelector];

    if ($providers.length === 0 || !warningSelectors) {
        return;
    }

    const $fallback = $(warningSelectors.fallbackSelector);
    const $warning = $(warningSelectors.warningSelector);

    const allowFallback = !!$fallback.prop('checked');
    const selectedCount = $providers.find('option:selected').length;
    const applicableSelectedCount = $providers.find('option:selected:not(:disabled)').length;
    const showWarning = !allowFallback && selectedCount > 0 && applicableSelectedCount === 0;

    $warning.toggleClass('displayNone', !showWarning);
}

export async function syncOpenRouterProvidersForModel(modelId, providersSelector) {
    const $providers = $(providersSelector);

    const refreshWarningState = () => {
        updateOpenRouterProvidersWarning(providersSelector);
    };

    if (!modelId || !modelId.includes('/')) {
        $providers.find('option').prop('disabled', false);
        $providers.trigger('change.select2');
        refreshWarningState();
        return;
    }

    try {
        const response = await fetch('/api/openrouter/models/providers', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ model: modelId }),
        });

        if (!response.ok) {
            refreshWarningState();
            return;
        }

        const providerNames = await response.json();

        if (!Array.isArray(providerNames) || providerNames.length === 0) {
            $providers.find('option').prop('disabled', false);
            $providers.trigger('change.select2');
            refreshWarningState();
            return;
        }

        $providers.find('option').each(function () {
            const isAvailable = providerNames.includes($(this).val());
            $(this).prop('disabled', !isAvailable);
        });

        $providers.trigger('change.select2');
        refreshWarningState();
    } catch (error) {
        console.error('Failed to fetch OpenRouter providers for model', error);
        refreshWarningState();
    }
}

export async function syncNanoGptProvidersForModel(modelId, providersSelector) {
    const $providers = $(providersSelector);

    const refreshWarningState = () => {
        updateNanoGptProvidersWarning(providersSelector);
    };

    if (!modelId) {
        $providers.find('option').prop('disabled', false);
        $providers.trigger('change.select2');
        refreshWarningState();
        return;
    }

    try {
        const response = await fetch('/api/nanogpt/models/providers', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ model: modelId }),
        });

        if (!response.ok) {
            refreshWarningState();
            return;
        }

        const data = await response.json();
        const providerIds = Array.isArray(data?.providers) ? data.providers : [];

        if (!data?.supportsProviderSelection || providerIds.length === 0) {
            $providers.find('option').each(function () {
                $(this).prop('disabled', Boolean($(this).val()));
            });
            $providers.trigger('change').trigger('change.select2');
            refreshWarningState();
            return;
        }

        $providers.find('option').each(function () {
            const value = $(this).val();
            const isAvailable = !value || providerIds.includes(value);
            $(this).prop('disabled', !isAvailable);
        });

        $providers.trigger('change.select2');
        refreshWarningState();
    } catch (error) {
        console.error('Failed to fetch NanoGPT providers for model', error);
        refreshWarningState();
    }
}

export function updateNanoGptProvidersWarning(providersSelector) {
    const $providers = $(providersSelector);

    if ($providers.length === 0) {
        return;
    }

    const selectedCount = $providers.find('option:selected').length;
    const applicableSelectedCount = $providers.find('option:selected:not(:disabled)').length;
    const showWarning = selectedCount > 0 && applicableSelectedCount === 0;

    $('#nanogpt_provider_warning').toggleClass('displayNone', !showWarning);
}

/**
 * Fills the OpenRouter and NanoGPT provider selects and sets up their dropdowns.
 */
export function initModelProviderSelects() {
    const providersSelect = $('.openrouter_providers');
    for (const provider of OPENROUTER_PROVIDERS) {
        providersSelect.append($('<option>', {
            value: provider,
            text: provider,
        }));
    }

    const nanoGptProvidersSelect = $('#nanogpt_provider');
    for (const provider of NANOGPT_PROVIDERS) {
        nanoGptProvidersSelect.append($('<option>', {
            value: provider.id,
            text: provider.label,
        }));
    }

    if (isMobile()) {
        return;
    }

    $('.openrouter_quantizations').select2({
        closeOnSelect: false,
        placeholder: t`Select quantizations. No selection = all quantizations.`,
        searchInputCssClass: 'text_pole',
        searchInputPlaceholder: t`Search quantizations...`,
        width: '100%',
    });
    providersSelect.select2({
        sorter: data => data.sort((a, b) => a.text.localeCompare(b.text)),
        placeholder: t`Select providers. No selection = all providers.`,
        searchInputPlaceholder: t`Search providers...`,
        searchInputCssClass: 'text_pole',
        width: '100%',
        closeOnSelect: false,
    });
    providersSelect.on('select2:select', function (/** @type {any} */ evt) {
        const element = evt.params.data.element;
        const $element = $(element);

        $element.detach();
        $(this).append($element);
        $(this).trigger('change');
    });
    nanoGptProvidersSelect.select2({
        sorter: data => data.sort((a, b) => a.text.localeCompare(b.text)),
        placeholder: t`Select providers. No selection = all providers.`,
        searchInputPlaceholder: t`Search providers...`,
        searchInputCssClass: 'text_pole',
        width: '100%',
        allowClear: true,
    });
}
