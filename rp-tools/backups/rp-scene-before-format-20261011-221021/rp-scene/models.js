export const sceneModels = Object.freeze({
    chroma: { id: 'chroma', label: 'Chroma', references: false, resolution: '1024x1024' },
    seed: { id: 'seedream-v5.0-lite', label: 'Seedream 5 Lite', references: true, resolution: '2048x2048' },
    qwen: { id: 'qwen-image-2.1-turbo', label: 'Qwen Image 2.1 Turbo', references: true, resolution: '1k' },
    wai: { id: 'wai-illustrious-sdxl', label: 'WAI Illustrious SDXL', references: true, maxReferences: 1, maxPromptCharacters: 3000, resolution: '1024x1024' },
    anime: { id: 'nsfw-gen-illustrious', label: 'Animagine XL 4.0', references: true, maxReferences: 1, maxPromptCharacters: 3000, resolution: '1024x1024', promptFormat: 'tags' },
});

export function chooseModel(context, requested) {
    const alias = String(requested || context.extensionSettings?.rp_scene?.model || 'seed').trim().toLowerCase();
    if (!Object.hasOwn(sceneModels, alias)) throw new Error('Modèle inconnu. Utilise model=chroma, model=seed, model=qwen, model=wai ou model=anime.');
    return { alias, ...sceneModels[alias] };
}

export function rememberModel(context, model) {
    context.extensionSettings.rp_scene ??= {};
    context.extensionSettings.rp_scene.model = model.alias;
    context.saveSettingsDebounced();
}
