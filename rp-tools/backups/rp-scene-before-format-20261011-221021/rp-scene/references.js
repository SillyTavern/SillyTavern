export function useLastImage(value = 'false') {
    if (value === true || String(value).toLowerCase() === 'true') return true;
    if (value === false || String(value).toLowerCase() === 'false') return false;
    throw new Error('li doit être true ou false.');
}

export function selectReferences(context, includeLast = false) {
    const character = context.characters?.[context.characterId];
    if (!character?.avatar || character.avatar === 'none') {
        throw new Error('Le personnage actif doit avoir un avatar pour /scene.');
    }
    const references = [{ role: 'avatar', url: `/characters/${encodeURIComponent(character.avatar)}` }];
    if (includeLast) {
        let previous;
        for (const message of [...context.chat].reverse()) {
            const media = message.extra?.media || [];
            const selected = media[message.extra?.media_index ?? 0];
            const candidates = [selected, ...[...media].reverse()];
            previous = candidates.find(item => item?.type === 'image' && item.source === 'generated');
            if (previous) break;
        }
        if (!previous) throw new Error('Aucune image générée dans ce chat. Utilise li=false.');
        references.push({ role: 'previous', url: previous.url });
    }
    return references;
}

export function makeImageRequest(prompt, imageDataUrls, model) {
    if (!model?.id) throw new Error('Modèle image manquant.');
    if (!model.references && imageDataUrls.length) throw new Error('Ce modèle n’accepte pas de références.');
    if (model.maxReferences && imageDataUrls.length > model.maxReferences) throw new Error(`${model.label} accepte au maximum ${model.maxReferences} référence.`);
    const request = {
        model: model.id,
        prompt: imageDataUrls.length ? `Reference image 1 defines the main character's identity and stable appearance. Preserve those features while rendering the current scene described below. Do not copy the avatar's background, outfit, or pose if they conflict with the scene.${imageDataUrls.length > 1 ? ' Reference image 2 is optional continuity guidance for visual style and compatible scene details only; it must not override character identity or the current action.' : ''}\n\n${prompt}` : prompt,
        resolution: model.resolution,
        nImages: 1,
    };
    if (imageDataUrls.length) request.imageDataUrls = imageDataUrls;
    if (model.promptFormat === 'tags') {
        request.prompt = `${imageDataUrls.length ? 'reference character appearance, ' : ''}${prompt}`;
    }
    if (model.alias === 'qwen') request.aspect_ratio = '1:1';
    if (model.maxPromptCharacters && request.prompt.trim().length > model.maxPromptCharacters) {
        throw new Error(`Le prompt dépasse la limite de ${model.maxPromptCharacters} caractères de ${model.label}.`);
    }
    return request;
}
