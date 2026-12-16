---
name: audit
description: Lance un audit du bot par angle (acces, entrees, webhooks, fiabilite, docs, ergonomie, argent) a partir des prompts de docs/audits.md et ecrit un plan numerote des points trouves. Sans argument, lance les 7 angles en parallele et fusionne les rapports. « /audit corriger [plan] » traite ensuite le plan par lots d'agents, sans laisser aucun point de cote.
argument-hint: "[acces|entrees|webhooks|fiabilite|docs|ergonomie|argent] | corriger [audits/plan-AAAA-MM-JJ.md]"
---

# Audit par angle

Les prompts d'audit vivent dans `docs/audits.md` — c'est la seule source. Lis ce fichier à chaque invocation (il a pu changer depuis la dernière fois) ; ne réécris jamais un prompt de mémoire.

Deux phases, lancées séparément : **l'audit** (rapport et plan, aucune modification) puis, sur demande, **la correction** (`/audit corriger`). Entre les deux, l'utilisateur lit le rapport.

## Correspondance argument → section

| Argument | Section de `docs/audits.md` |
|---|---|
| `acces` | 1. Accès et permissions Discord |
| `entrees` | 2. Entrées Discord et contenus affichés |
| `webhooks` | 3. Webhooks et intégrations |
| `fiabilite` | 4. Fiabilité, ressources et déploiement |
| `docs` | 5. Documentation et conventions du projet |
| `ergonomie` | 6. Ergonomie Discord |
| `argent` | 7. Argent et données personnelles |

Accepte les variantes évidentes (accents, majuscules, `securite` → `acces` + `entrees`, `permissions`, `roles` → `acces`, `saisies`, `modals`, `mentions`, `fichiers` → `entrees`, `site`, `sheets`, `cdn`, `rattrapage` → `webhooks`, `deploiement`, `docker`, `crash` → `fiabilite`, `readme`, `conventions`, `documentation` → `docs`, `ux`, `textes`, `panneau` → `ergonomie`, `factures`, `commandes`, `rgpd`, `donnees-personnelles` → `argent`…). `corriger` (ou `correction`, `corrige`, `fix`) lance la phase de correction. Si l'argument ne correspond à rien, liste les angles disponibles et arrête-toi. Si une section a été ajoutée à `docs/audits.md` sans figurer ici, elle compte aussi comme un angle (nom = son titre).

## Phase 1 — Audit

1. Lis `docs/audits.md`.
2. Pour chaque angle demandé (un seul avec argument, tous sans argument), construis le prompt complet : le bloc de la section + le bloc « Format de sortie commun », mot pour mot.
3. Lance un agent `general-purpose` par angle avec ce prompt — tous dans le même message pour qu'ils tournent en parallèle. Un angle seul passe aussi par un agent, pour que l'audit parte d'un contexte neuf, sans les présupposés de la conversation en cours.
4. Quand tous les rapports sont revenus, vérifie toi-même chaque problème « Indispensable avant prod » en relisant le code à la ligne indiquée : écarte ceux qui ne tiennent pas, ou qui contredisent une décision documentée dans README.md ou docs/, et signale-les comme écartés avec la raison.
5. Rends un rapport unique en français :
   - classé par gravité, puis par angle ;
   - doublons entre angles fusionnés (un même fichier:ligne signalé par deux agents = un seul point, en citant les deux angles) ;
   - chaque point : son identifiant (étape 6), fichier:ligne (lien markdown cliquable), scénario de défaillance, correction proposée ;
   - sépare les points du domaine **site** (améliorations facultatives des sites, jamais exigées par le bot) de ceux du bot, et signale tout point du bot dont la correction toucherait ce que reçoivent les sites ;
   - à la fin : les points écartés à l'étape 4, puis ce qu'aucun angle n'a couvert si tu le remarques.
6. Écris le plan de suivi `audits/plan-AAAA-MM-JJ.md` (date du jour ; suffixe `-2`, `-3` si le fichier existe ; dossier ignoré par git) : **tous** les points du rapport, écartés compris, un par ligne, au format de la section « Plan de suivi » ci-dessous, statut `à faire` (ou `écarté` avec la raison de l'étape 4). Termine le rapport par le chemin du plan et le nombre de points qu'il contient : ce nombre doit égaler celui du rapport.

## Phase 2 — Correction (`/audit corriger [plan]`)

Le plan est la seule mémoire de la correction : la conversation peut être résumée en cours de route, le fichier non. Relis-le avant chaque étape et mets-le à jour après chaque lot, jamais de mémoire. Un point absent du plan ou d'un retour d'agent n'est pas traité.

1. **Plan.** Prends celui passé en argument, sinon le plus récent de `audits/`. Aucun plan : propose de lancer l'audit et arrête-toi. Reprise d'une correction interrompue : un point `en cours` redevient `à faire` (son agent n'a pas rendu compte) ; vérifie avec `git status` / `git diff` ce qui a déjà été modifié pour lui.
2. **Compatibilité avec les sites.** Une mise à jour du bot ne doit jamais obliger à modifier un site existant (voir la contrainte de `docs/audits.md`). Chaque point du domaine `site` passe à `écarté` (raison : correction côté site seulement, hors bot) ; le résumé final les liste comme améliorations facultatives des sites. Un point du bot dont la correction toucherait ce que les sites reçoivent (forme ou sens d'un payload, signature, envoi vers des abonnements existants, statuts réessayés) passe à `à écarter ?` s'il ne peut pas rester compatible ; s'il le peut, la limite est écrite dans sa ligne du plan et transmise à l'agent.
3. **Lots.** Regroupe les points `à faire` d'après les **fichiers qu'ils modifieront** (le fichier:ligne, plus ce que la correction proposée touche : handler et service qu'il appelle, test, migration, README), pas d'après l'angle : un lot = un ensemble de fichiers, environ 3 à 8 points, un même domaine si possible. `src/events/interactionCreate.ts` est partagé par presque tous les domaines : deux lots qui le touchent ne tournent jamais en même temps. Plus généralement, deux lots qui partagent un fichier vont dans des **vagues** successives (deux agents écraseraient mutuellement leurs modifications). Une migration Prisma est seule dans sa vague (le dossier créé et `schema.prisma` sont partagés). Inscris le lot de chaque point dans le plan.
4. **Validation par l'utilisateur — obligatoire.** Présente le découpage avec `AskUserQuestion` (ou, faute de cet outil, un message qui attend sa réponse) : pour chaque vague, ses lots, leurs identifiants et leurs fichiers ; les points qui touchent à ce que reçoivent les sites, avec la limite de compatibilité de chacun ; le fait que chaque lot vérifié sera committé (étape 7). Aucun agent ne part sans son accord explicite. S'il modifie le découpage, réécris le plan et représente-le.
5. **Une vague à la fois.** Passe ses points à `en cours` dans le plan, puis lance un agent `general-purpose` par lot, modèle `sonnet`, tous dans le même message. Son prompt : la « Consigne commune de correction » de `docs/audits.md` mot pour mot, puis, pour chacun de ses points, la ligne du plan et le paragraphe complet du rapport (scénario, correction proposée), puis la liste exacte des fichiers du lot.
6. **Retours.** Pour chaque agent, confronte sa réponse à la liste de ses identifiants : un identifiant absent ou sans preuve reste `à faire`. Reporte dans le plan statut et preuve de chacun. `bloqué` (il faut un fichier d'un autre lot, ou la correction contredit une décision) → `à faire` avec la note, replacé dans une vague suivante. `à écarter ?` → reste ouvert jusqu'à la décision de l'utilisateur (étape 9).
7. **Contrôle et commit de la vague.** `npx tsc -p tsconfig.json --noEmit` puis `npm test` ; si une migration a été ajoutée, `npx prisma migrate deploy` sur la base de dev (jamais `migrate reset`) ; si `Dockerfile`, `package.json` ou `docker/` ont changé, `docker build -t roxwood-network-test .`. Un échec : identifie le lot fautif, repasse ses points à `à faire` avec l'erreur ; ne committe pas un lot cassé. Sinon, un commit par lot (`git add` de ses seuls fichiers), message en français dans le style des commits du dépôt (`git log`), corps qui cite les identifiants corrigés. Inscris le commit dans la colonne Preuve. Ne lance pas le bot toi-même : les vérifications dans Discord reviennent à l'utilisateur (étape 10).
8. **Vagues suivantes** jusqu'à ce qu'aucun lot ne reste. Des points revenus `à faire` forment de nouveaux lots : présente-les à l'utilisateur comme à l'étape 4 avant de les lancer.
9. **Contre-vérification.** Un agent `general-purpose` neuf, qui n'a rien corrigé, reçoit tous les points `corrigé` (ligne du plan + scénario du rapport) et relit le code actuel pour dire de chacun : « tenu » ou « rouvert » avec la raison. Il ne modifie rien. Un point rouvert repart en `à faire` (étapes 3 à 8). Puis présente à l'utilisateur, en une fois, les points `à écarter ?` avec la raison de chaque agent : il décide de chacun (`écarté` avec sa raison, ou `à faire`).
10. **Clôture.** La phase n'est terminée que si chaque ligne du plan est `corrigé` (contre-vérifié), `écarté` (raison validée par l'utilisateur, ou par l'audit pour les faux positifs de la phase 1, ou domaine site). Il reste une ligne `à faire` ou `en cours` : la correction n'est pas finie, dis-le et reprends. Résumé final : décompte par statut (le total doit égaler le nombre de lignes du plan), commits, liste des gestes à tester sur le serveur Discord de test (points « vérifié par : non vérifiable par l'agent »), puis les améliorations facultatives côté site.

## Plan de suivi

Un tableau, une ligne par point, identifiant stable : préfixe de l'angle (`ACC`, `ENT`, `WEB`, `FIA`, `DOC`, `ERG`, `ARG`) et numéro. Un point fusionné de deux angles prend le préfixe du premier et cite l'autre dans le titre.

```markdown
# Plan de correction — audit du AAAA-MM-JJ

Statuts : à faire · en cours · corrigé · à écarter ? · écarté

| ID | Gravité | Domaine | Fichier:ligne | Point | Lot | Statut | Preuve |
|---|---|---|---|---|---|---|---|
| ACC-1 | Indispensable | monitoring | src/events/interactionCreate.ts:2187 | … | L1 | à faire | |
```

La colonne Preuve dit ce qui atteste le statut : commit et vérification pour `corrigé`, raison et qui l'a validée pour `écarté`. Les paragraphes complets (scénario, correction proposée) restent dans le rapport ; recopie-les sous le tableau, rangés par identifiant, pour qu'une reprise après résumé de la conversation les retrouve.

## Ce que l'audit ne fait pas

La phase 1 ne modifie ni code, ni données, ni documentation, ne lance pas le bot et ne committe rien : le rapport s'arrête sur une proposition, l'utilisateur choisit s'il lance la correction. La phase 2 ne modifie que les fichiers des lots validés et ne pousse rien.
