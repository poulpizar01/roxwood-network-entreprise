# Bot Roxwood Network Entreprise : passer de la 1.1.0 à la 1.2.0

Pour l'opérateur du VPS. Les nouveautés sont dans les [notes de version](https://github.com/poulpizar01/roxwood-network-entreprise/releases/tag/v1.2.0).

**Un seul point à vérifier à côté du code :** les salons de coffres dans Discord, après la mise à jour (ci-dessous). Rien à changer dans le `.env`. La base se met à jour seule au démarrage, et le bot est coupé quelques secondes.

Choisir un moment calme : un log de coffre posté pendant ce redémarrage n'est pas relu. Les coupures suivantes sont rattrapées.

Ce guide vaut aussi si la 1.2.0 du 24 décembre est déjà installée : elle a été republiée.

## Mettre à jour

Depuis le dossier du bot :

```bash
git status --porcelain --untracked-files=no    # ne doit rien afficher
git pull --ff-only origin master
docker compose build bot
docker compose up -d
docker compose ps                              # « bot » doit être « Up », pas « Restarting »
docker compose logs --tail 60 bot              # doit afficher « Connecte en tant que … »
```

Si le premier résultat n'est pas vide, si le `git pull` refuse ou si le bot ne démarre pas, ne pas continuer et le signaler au développeur.

## Vérifier les salons de coffres

Dans Discord, ouvrir le panneau Monitoring : chaque salon de coffre doit être lisible. Le bot a besoin de « Voir le salon » et « Voir l'historique des messages ».

Ajouter ensuite les coffres supplémentaires avec le bouton « Ajouter un coffre supplémentaire » : rien d'antérieur à l'ajout d'un salon n'est lu.

## Revenir à la 1.1.0

Ne pas le faire seul : contrairement aux sites, revenir à l'ancien code ne suffit pas. Prévenir le développeur.
