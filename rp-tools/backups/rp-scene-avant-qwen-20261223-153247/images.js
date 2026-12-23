import { getBase64Async, saveBase64AsFile } from '/scripts/utils.js';
import { makeImageRequest } from './references.js';

export async function generateReferencedImage(context, prompt, references, isCurrentChat, model) {
    const dataUrls = [];
    for (const reference of references) {
        const url = new URL(reference.url, location.origin);
        if (url.origin !== location.origin || !/^\/(characters|user\/images)\//.test(url.pathname)) {
            throw new Error('La référence doit être un avatar ou une image locale de SillyTavern.');
        }
        const response = await fetch(url);
        if (!response.ok) throw new Error('Impossible de charger une image de référence.');
        const blob = await response.blob();
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type) || blob.size > 30 * 1024 * 1024) {
            throw new Error('Référence incompatible : PNG, JPEG ou WebP, maximum 30 Mo.');
        }
        dataUrls.push(await getBase64Async(blob));
    }
    if (!isCurrentChat()) throw new Error('Le chat a changé. Relance /scene.');
    const request = makeImageRequest(prompt, dataUrls, model);
    const response = await fetch('/api/sd/nanogpt/generate', {
        method: 'POST', headers: context.getRequestHeaders(),
        body: JSON.stringify(request),
    });
    if (!response.ok) throw new Error(`NanoGPT n’a pas généré l’image (HTTP ${response.status}).`);
    const result = await response.json();
    if (typeof result.image !== 'string' || !result.image) throw new Error('NanoGPT a renvoyé une image vide.');
    const base64 = result.image.replace(/^data:image\/[^;]+;base64,/, '');
    const format = base64.startsWith('/9j/') ? 'jpg' : base64.startsWith('iVBOR') ? 'png' : base64.startsWith('UklGR') ? 'webp' : null;
    if (!format) throw new Error('Le format de l’image reçue est inconnu.');
    const character = context.characters[context.characterId];
    const path = await saveBase64AsFile(base64, character.name, `scene_${Date.now()}`, format);
    if (!isCurrentChat()) {
        toastr.warning('Le chat a changé : l’image est sauvegardée dans la galerie du personnage.');
        return path;
    }
    const message = {
        name: character.name, is_user: false, is_system: true,
        send_date: new Date().toISOString(), mes: `[Image de la scène : ${prompt}]`,
        extra: {
            media: [{ url: path, type: 'image', title: prompt, source: 'generated', generation_type: 6 }],
            media_display: 'gallery', media_index: 0, inline_image: false,
            rp_scene: {
                model: model.id,
                prompt_format: model.promptFormat || 'caption',
                actual_prompt: request.prompt,
                resolution: request.resolution,
                pipeline_version: '1.5.0',
                text_source: context.chatCompletionSettings?.chat_completion_source,
                text_model: context.chatCompletionSettings?.openrouter_model,
                references: references.map(ref => ({ ...ref })),
            },
        },
    };
    context.chat.push(message);
    const id = context.chat.length - 1;
    await context.eventSource.emit(context.eventTypes.MESSAGE_RECEIVED, id, 'extension');
    context.addOneMessage(message);
    await context.eventSource.emit(context.eventTypes.CHARACTER_MESSAGE_RENDERED, id, 'extension');
    await context.saveChat();
    context.scrollOnMediaLoad();
    return path;
}
