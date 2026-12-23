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
        prompt: imageDataUrls.length ? `Create a new image of the scene below. Use reference image 1 only for the matching characters' facial identity, hair, eyes and stable physical appearance. Rebuild the pose, camera angle, clothing, subject placement and background from the scene description; do not reproduce the reference composition or orientation. If multiple people appear in the reference, match each by their individual visible features, never combine them.${imageDataUrls.length > 1 ? ' Reference image 2 provides compatible style and continuity cues only; the scene description takes priority over its pose, clothing and composition.' : ''}\n\n${prompt}` : prompt,
        resolution: model.resolution,
        nImages: 1,
    };
    if (imageDataUrls.length) request.imageDataUrls = imageDataUrls;
    if (model.promptFormat === 'tags') {
        request.prompt = prompt;
    }
    if (model.maxPromptCharacters && request.prompt.trim().length > model.maxPromptCharacters) {
        throw new Error(`Le prompt dépasse la limite de ${model.maxPromptCharacters} caractères de ${model.label}.`);
    }
    return request;
}
