# Ton installation SillyTavern pour le RP

## Ouvrir et arrêter

Double-clique sur **SillyTavern RP** sur le Bureau, ou sur Lancer-RP.cmd dans ce dossier. Le serveur démarre en arrière-plan, puis ton navigateur ouvre http://127.0.0.1:8000. Un second lancement ouvre l'installation déjà démarrée.

Fermer l'onglet ne coupe pas le serveur. Pour l'arrêter, attends la fin de la réponse en cours, puis utilise **Arrêter SillyTavern RP** ou Arreter-RP.cmd. Aucun lancement automatique à l'ouverture de Windows n'est configuré.

L'installation est accessible depuis cet ordinateur uniquement. Les personnages, conversations, univers et réglages sont stockés dans data/default-user.

## Ta connexion et ton mode RP

- Fournisseur **OpenRouter**, type **Chat Completion**, modèle **deepseek/deepseek-v3.2**.
- Clé enregistrée dans le stockage local des secrets de SillyTavern, sans exposition des clés par l'API locale.
- Profil enregistré : **OpenRouter - DeepSeek V3.2 - RP EN / Input FR** ; reconnexion automatique activée.
- Preset : **RP English - French Input**.
- **Tu écris en français ; le RP répond en anglais.** Tes paroles et actions sont comprises dans la fiction comme si tu les avais formulées dans la langue des autres personnages. Le narrateur ne traduit pas ton message, ne commente pas la langue et ne crée pas de barrière linguistique. Pour un personnage qui parle explicitement une autre langue dans l'histoire, précise-le dans ta scène.
- Température **0,9**, contexte de départ **16 384 tokens**, maximum de réponse **600 tokens**, réponses affichées progressivement. Le contexte utilisé est inférieur à la capacité maximale du modèle ; tu peux le régler selon tes besoins.
- Le preset est indépendant de la connexion : changer de preset ne change pas automatiquement ton fournisseur.
- **RP Narrator** est installé et sélectionné pour commencer un univers de ton choix. Ses messages sont en anglais. Ta persona **Player** est créée, avec une description vide à personnaliser.
- Sauvegardes automatiques natives des conversations et des réglages activées.

Le comportement linguistique est défini dans **Main Prompt** du preset, dans les réglages Chat Completion. Les fiches importées peuvent contenir des instructions contradictoires : adapte leur prompt si elles imposent une réponse en français.

## Commencer une partie

1. Ouvre SillyTavern. La connexion OpenRouter doit devenir valide après le chargement.
2. Vérifie le profil et le preset ci-dessus dans **API Connections** et les réglages de génération.
3. Dans **RP Narrator**, écris en français ton univers, le ton souhaité et une courte présentation de ton personnage, ou commence directement une scène.
4. Envoie ton message : le narrateur continue l'histoire en anglais.

Exemple : Je pousse la porte de la taverne et je dis au serveur : « Bonsoir, une table pour une personne, s'il vous plaît. » Le serveur répond dans la scène en anglais, sans considérer que ton personnage parle français.

L'interface suit la langue du navigateur. Pour forcer le français, ouvre les réglages utilisateur (icône personnage avec roue dentée), puis **UI Language → Français**. La langue de l'interface est indépendante de celle du RP.

## Personnages, persona et mémoire

Dans la gestion des personnages, utilise **Create** pour une nouvelle fiche ou **Import** pour une carte PNG/JSON. Le fichier rp-tools/Narrateur RP.json est une copie importable du narrateur. Dans la gestion des personas, modifie **Player** pour définir ton personnage : nom, avatar, description.

Utilise **World Info / Lorebooks** pour les lieux, factions et faits de ton univers. Les anciennes parties du chat sortent progressivement du contexte du modèle dans une longue conversation : conserve les événements essentiels dans un résumé ou une note d'auteur. Le chat sauvegardé peut être plus long que ce qui est envoyé au modèle.

## Sauvegarder, restaurer et mettre à jour

Double-clique sur Sauvegarder-RP.cmd après la fin d'une génération. Une archive de data et config.yaml est créée dans sauvegardes-rp. Les archives incluent les secrets de connexion : garde-les privées. Ces données et les journaux du serveur sont exclus de Git.

Pour restaurer : arrête SillyTavern, conserve une copie des données actuelles, puis restaure le dossier data et config.yaml de l'archive dans ce dossier.

Pour mettre à jour : sauvegarde, arrête le serveur, puis utilise UpdateAndStart.bat, fourni par SillyTavern. Il lance ensuite le serveur dans une console ; ferme cette console pour arrêter cette instance avant de réutiliser le raccourci RP.

Si le raccourci affiche une erreur, les journaux sont dans rp-tools/.runtime/server.log et server-error.log. Start.bat reste disponible pour un lancement dans une console de diagnostic.

## Vérification initiale

L'installation locale et le modèle disponible via OpenRouter ont été vérifiés. Un essai de génération avec une entrée française a produit une réponse anglaise sans commentaire de traduction. Deux courts appels de contrôle ont été effectués, pour un coût total déclaré par OpenRouter d'environ **0,000337 USD**. Les générations suivantes utilisent le solde de ton compte OpenRouter.

Documentation officielle : [installation Windows](https://docs.sillytavern.app/installation/windows/), [connexions API](https://docs.sillytavern.app/usage/api-connections/), [DeepSeek V3.2 sur OpenRouter](https://openrouter.ai/deepseek/deepseek-v3.2?view=api).
