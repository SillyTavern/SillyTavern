import { getContext } from '/scripts/st-context.js';
import { SlashCommandParser } from '/scripts/slash-commands/SlashCommandParser.js';
import { SlashCommand } from '/scripts/slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandNamedArgument, SlashCommandArgument } from '/scripts/slash-commands/SlashCommandArgument.js';
import { buildSceneInput, sceneInstructionForModel } from './context.js';
import { useLastImage, selectReferences } from './references.js';
import { generateReferencedImage } from './images.js';
import { prepareContinuity, continuityTranscript } from './continuity.js';
import { chooseModel, rememberModel } from './models.js';

let busy = false;

async function drawScene(args, direction) {
    if (busy) {
        toastr.warning('Une génération /scene est déjà en cours.');
        return '';
    }
    busy = true;
    let progress;
    try {
        const context = getContext();
        const chatId = context.getCurrentChatId();
        const characterId = context.characterId;
        const tags = args.donboru ?? args.danbooru ?? '';
        buildSceneInput(context, args.depth ?? 2, String(direction || ''), '', tags);
        const model = chooseModel(context, args.model);
        const includeLast = useLastImage(args.li ?? 'false');
        if (includeLast && !model.references) throw new Error(`${model.label} n’accepte pas d’image. Utilise li=false, model=seed ou model=qwen.`);
        if (includeLast && model.maxReferences === 1) throw new Error(`${model.label} accepte une seule référence, réservée à l’avatar. Utilise li=false ou choisis model=seed / model=qwen pour inclure aussi la dernière image.`);
        const references = model.references ? selectReferences(context, includeLast) : [];
        if (args.model) {
            rememberModel(context, model);
            toastr.info(`${model.label} mémorisé pour /scene.${model.references ? '' : ' Génération à partir du texte, sans avatar.'}`);
        }
        const isCurrentChat = () => {
            const latest = getContext();
            return latest.getCurrentChatId() === chatId && latest.characterId === characterId;
        };
        progress = toastr.info('Suivi des vêtements et du lieu depuis le début du chat…', '/scene', { timeOut: 0 });
        const continuityState = await prepareContinuity(context, isCurrentChat);
        const historySnapshot = JSON.stringify(continuityTranscript(context));
        const input = buildSceneInput(context, args.depth ?? 2, String(direction || ''), continuityState, tags);
        toastr.clear(progress);
        progress = toastr.info('Préparation de la scène avec le modèle de texte…', '/scene', { timeOut: 0 });
        const generated = await context.generateRaw({
            prompt: [{ role: 'system', content: sceneInstructionForModel(model) }, { role: 'user', content: input }],
            responseLength: 400,
            trimNames: false,
        });
        toastr.clear(progress);
        progress = null;
        const prompt = String(generated || '').trim();
        if (!prompt) throw new Error('Le modèle de texte n’a pas produit de description.');
        const current = getContext();
        if (current.getCurrentChatId() !== chatId || current.characterId !== characterId) {
            throw new Error('Le chat a changé. Relance /scene dans le chat souhaité.');
        }
        if (JSON.stringify(continuityTranscript(current)) !== historySnapshot) {
            throw new Error('La scène a changé pendant la préparation. Relance /scene.');
        }
        progress = toastr.info(`Génération avec ${model.label}${model.references ? ' et les références' : ' à partir du texte'}…`, '/scene', { timeOut: 0 });
        return await generateReferencedImage(context, prompt, references, isCurrentChat, model);
    } catch (error) {
        toastr.error(error.message || 'Impossible de préparer la scène.', '/scene');
        return '';
    } finally {
        if (progress) toastr.clear(progress);
        busy = false;
    }
}

export function init() {
    if (SlashCommandParser.commands.scene) {
        toastr.warning('La commande /scene existe déjà. RP Scene ne la remplace pas.');
        return;
    }
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scene',
        aliases: ['rp-scene'],
        callback: drawScene,
        namedArgumentList: [SlashCommandNamedArgument.fromProps({
            name: 'model', description: 'chroma, seed, qwen, wai ou anime. Le choix est mémorisé pour les prochaines commandes /scene.',
            typeList: [ARGUMENT_TYPE.STRING],
        }), SlashCommandNamedArgument.fromProps({
            name: 'donboru', description: 'Mots-clés visuels séparés par des virgules, entre guillemets. Pour cette image uniquement ; le contexte reste prioritaire.',
            typeList: [ARGUMENT_TYPE.STRING],
        }), SlashCommandNamedArgument.fromProps({
            name: 'danbooru', description: 'Autre orthographe de donboru.',
            typeList: [ARGUMENT_TYPE.STRING],
        }), SlashCommandNamedArgument.fromProps({
            name: 'depth', description: 'Messages pour l’action récente, entre 2 et 10 (défaut : 2). La continuité utilise tout le chat.',
            typeList: [ARGUMENT_TYPE.NUMBER], defaultValue: '2',
        }), SlashCommandNamedArgument.fromProps({
            name: 'li', description: 'Inclure la dernière image générée de ce chat comme seconde référence (défaut : false).',
            typeList: [ARGUMENT_TYPE.BOOLEAN], defaultValue: 'false',
        })],
        unnamedArgumentList: [SlashCommandArgument.fromProps({
            description: 'Remarques libres en français : cadrage, sujet à mettre en valeur, point de vue. Ne remplacent pas l’action du chat.', typeList: [ARGUMENT_TYPE.STRING],
        })],
        helpString: 'model=seed, model=chroma, model=qwen, model=wai ou model=anime mémorise le modèle pour /scene. Seed, Qwen, WAI et Anime utilisent l’avatar ; Chroma utilise seulement le texte. WAI et Anime acceptent une seule référence (avatar), donc li=false. Anime utilise des mots-clés pour une illustration non explicite. donboru="close-up, warm lighting" (alias danbooru) ajoute des indications visuelles non explicites pour cette image uniquement, sans remplacer le contexte. li=true ajoute la dernière image pour Seed/Qwen. depth=2 par défaut, continuité depuis tout le chat. Options avant les remarques. Exemple : /scene model=anime donboru="close-up, warm lighting" li=false vue de Sam',
        returns: 'URL de l’image, ou chaîne vide si la génération échoue.',
    }));
}
