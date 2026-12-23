export const sceneModels = Object.freeze({
    seed: { id: 'seedream-v5.0-lite', label: 'Seedream 5 Lite', references: true, resolution: '2048x2048', promptFormat: 'edit' },
    wai: { id: 'wai-illustrious-sdxl', label: 'WAI Illustrious SDXL', references: true, maxReferences: 1, maxPromptCharacters: 3000, resolution: '1024x1024', promptFormat: 'tags' },
});

export function chooseModel(context, requested) {
    const alias = String(requested || context.extensionSettings?.rp_scene?.model || 'wai').trim().toLowerCase();
    if (!Object.hasOwn(sceneModels, alias)) throw new Error('Modèle inconnu. Utilise model=seed ou model=wai.');
    return { alias, ...sceneModels[alias] };
}

export function rememberModel(context, model) {
    context.extensionSettings.rp_scene ??= {};
    context.extensionSettings.rp_scene.model = model.alias;
    context.saveSettingsDebounced();
}
