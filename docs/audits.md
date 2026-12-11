# Prompts d'audit

Une revue généraliste (« est-ce prêt pour la prod ? ») trouve surtout un type de problème et passe à côté des autres. Ces prompts découpent l'audit en **angles indépendants**, à lancer séparément avant une mise en prod, après une grosse fonctionnalité, ou périodiquement.

Dans Claude Code : `/audit` lance les sept angles en parallèle et fusionne les rapports, `/audit <angle>` un seul (voir `.claude/skills/audit/`) ; chacun écrit un plan numéroté des points trouvés (`audits/`, ignoré par git), que `/audit corriger` traite ensuite par lots d'agents validés par l'utilisateur, jusqu'au dernier point. Ce fichier est la seule source des prompts : les modifier ici suffit.

Le bot n'a pas de socle partagé : chaque point est rangé par **domaine** (recrutement, service client, absences, monitoring, panneau, transverse) pour que la correction se découpe en lots cohérents. **Contrainte de compatibilité :** une mise à jour du bot ne doit jamais obliger à modifier un site existant. Un point qui ne se corrige que côté site est noté à titre d'information (domaine « site »), puis écarté de la correction du bot.

## Format de sortie commun

À ajouter à la fin de chaque prompt :

```
Lis README.md et docs/privacy.html avant de commencer : les choix qui y sont décrits (contrôle d'accès du panneau par la visibilité du salon, permission « Gérer le serveur » sur le monitoring, webhooks sortants plutôt qu'une API, 4xx non réessayés sauf 401/403, rattrapage limité aux ventes et factures, ledger de coffre jamais purgé…) sont des décisions déjà prises : ne les remets pas en cause et ne signale pas comme défaut un comportement qui y est documenté comme volontaire.

Contrainte : les sites déjà déployés ne doivent jamais avoir à être modifiés après une mise à jour du bot. Chaque correction proposée garde donc intact ce que le site reçoit : enveloppe { guildId, eventType, payload, sentAt }, noms, types et sens des champs existants, signature (HMAC-SHA256 hex du corps brut, en-tête X-Signature-256), adresses et abonnements déjà configurés, statuts HTTP réessayés ou non. Un champ ajouté n'est acceptable que si le site peut l'ignorer et que la correction marche sans lui. Si un problème ne se corrige que côté site, dis-le (domaine « site ») sans le classer Indispensable.

Pour chaque problème trouvé :
- fichier:ligne
- scénario concret de défaillance (quelle interaction, quel message ou quel état → quel résultat faux, crash ou fuite)
- correction proposée
- gravité : Indispensable avant prod / Fortement conseillé / Mineur
- domaine : recrutement, service client, absences, monitoring, panneau ou transverse (client, index, utils, config, Docker, docs) ; « site » si la correction se fait dans le site qui reçoit les webhooks

Classe les problèmes par gravité. Ne signale rien que tu n'as pas vérifié dans le code. N'écris aucune modification et ne lance pas le bot : rapport uniquement, en français.
```

## Consigne commune de correction

Donnée à chaque agent de la phase de correction (`/audit corriger`), suivie de ses points et de la liste des fichiers de son lot. La correction se fait par lots, en parallèle, et le plan (`audits/plan-*.md`) suit chaque point jusqu'à sa clôture : voir `.claude/skills/audit/SKILL.md`.

```
Lis README.md avant de commencer. Ses choix sont des décisions prises : une correction qui en contredirait une n'est pas faite, elle est signalée.

Tu corriges les seuls points listés ci-dessous, dans les seuls fichiers de ton lot. D'autres agents modifient d'autres fichiers en même temps : n'en touche aucun autre, ne lance aucune commande git qui modifie le dépôt (ni add, ni commit, ni checkout, ni stash), ne lance pas le bot (npm run dev : deux instances connectées se disputeraient chaque interaction). Ne lance aucune migration Prisma sauf si ton lot le prévoit ; jamais `prisma migrate reset` : une migration s'écrit à la main dans prisma/migrations/ (en préservant les données existantes) et s'applique avec `npx prisma migrate deploy`. Si un point exige un fichier hors de ton lot, ne le corrige pas : statut « bloqué », avec le fichier nécessaire.

Aucune correction ne doit obliger à modifier un site déjà déployé : ne change ni l'enveloppe des webhooks ({ guildId, eventType, payload, sentAt }), ni le nom, le type ou le sens d'un champ existant, ni la signature, ni le traitement des adresses et abonnements déjà enregistrés (un contrôle nouveau s'applique à la création, pas aux abonnements existants), ni le classement réessayable / définitif des réponses. Un champ ajouté doit pouvoir être ignoré par le site. Si la correction demandée ne tient pas dans ces limites : statut « à écarter ? », avec ce qui casserait côté site.

Pour chaque point : relis le code à la ligne indiquée (elle a pu bouger), confirme que le défaut existe toujours, corrige à la racine avec la modification la plus petite qui le règle entièrement, en suivant le style et les fonctions existantes du code voisin (services de src/services/, garde isStaffInteraction / isGuildManager / isAbsenceApprover, logger). Tout texte affiché dans Discord est en français avec ses accents. Un nouveau handler d'interaction est appelé avec `return await` dans le routeur (sinon un rejet tue le processus). Un calcul d'argent, une analyse de log de monitoring ou un contrôle d'accès modifié reçoit ou ajuste un test (test/, node:test). Vérifie ce que tu peux : typage (npx tsc -p tsconfig.json --noEmit), npm test.

Rends, en français, une ligne par identifiant reçu, sans en omettre aucun :
- identifiant
- statut : « corrigé », « bloqué » (avec la raison) ou « à écarter ? » (le défaut n'existe pas ou plus, ou sa correction contredit une décision documentée : cite-la)
- fichiers modifiés et, en une phrase, ce qui a changé
- vérifié par : la commande lancée et son résultat, ou « non vérifiable par l'agent » et ce qu'il faut tester sur le serveur Discord de test (ex. cliquer « Marquer payée » deux fois de suite)
Puis, à part, tout effet de bord remarqué hors de ton lot. Rien d'autre : pas de récapitulatif.
```

## 1. Accès et permissions Discord

```
Audite uniquement le contrôle d'accès du bot : qui peut déclencher quoi (src/events/interactionCreate.ts, src/commands/, src/events/messageReactionAdd.ts, src/services/guildConfigService.ts).
Cherche :
- tout bouton, menu ou modal de commande ou de candidature réservé au staff (statut, paiement, facture, livraison, réduction, retrait d'article, assignation) dont le handler ne revérifie pas isStaffInteraction sur la catégorie du ticket concerné ; une garde présente sur le bouton mais absente du menu ou du modal qu'il ouvre ;
- les actions du panneau Monitoring : isGuildManager vérifié sur le premier bouton, mais pas sur les menus et modals qui suivent (ajout et retrait de webhook, synchronisation Google Sheet, jobId, rôle en service, salons) ; dis si l'étape suivante est atteignable sans être passé par le bouton gardé ;
- les identifiants lus dans un customId ou dans les valeurs d'un menu (ticket, article, commande, abonnement, synchronisation, absence) utilisés sans vérifier qu'ils appartiennent à la guilde de l'interaction (interaction.guildId) ;
- les actions réservées au candidat ou au client (remplir le formulaire, « J'ai terminé d'envoyer mes fichiers », composer et valider la commande) déclenchables par un autre membre présent dans le salon, ou qui enregistrent les données au nom de celui qui clique plutôt que de l'ouvreur du ticket ;
- la validation des absences : isAbsenceApprover sur Accepter et Refuser, demande déjà résolue retraitée, demandeur qui valide sa propre absence ;
- l'escalade de droits par les rôles : un rôle d'acceptation, un rôle en service ou un rôle de gestion choisi dans le panneau qui porte des permissions dangereuses (Administrateur, Gérer le serveur, Gérer les rôles) ou qui est au-dessus du plus haut rôle de la personne qui le configure : le bot le distribuerait à sa place ;
- les effets automatiques déclenchés par le contenu d'un message (log « embauche » → candidature acceptée → rôle d'acceptation) : qui peut poster ce message, et un auteur autre que le webhook FiveM est-il écarté ;
- la réaction 🗑️ : qui peut supprimer un message de panneau, sur quels messages elle agit (message racine exclu, messages qui ne sont pas des panneaux), réaction posée par le bot lui-même ;
- la suppression automatique des messages d'autres bots dans un ticket : message porteur d'un bouton ou d'un menu supprimé quand même, message d'un humain supprimé ;
- /config : setDefaultMemberPermissions(ManageGuild) est seulement un réglage par défaut modifiable par les admins du serveur ; une action sensible qui ne revérifie pas la permission dans execute ;
- les messages éphémères qui contiennent un secret (secret de webhook, lien de Google Sheet) : bien éphémères, jamais renvoyés dans un message public ni dans un journal.
```

## 2. Entrées Discord et contenus affichés

```
Audite uniquement ce que le bot reçoit des membres (modals, menus, fichiers, messages) et ce qu'il réaffiche dans Discord.
Cherche :
- un texte saisi par un membre (réponses de candidature, motif d'absence, nom ou description d'article, champ de commande, profil boutique, libellé de webhook, ligne de Google Sheet) réinséré dans le content d'un message sans allowedMentions borné : @everyone, @here ou une mention de rôle ferait sonner tout le serveur ;
- les limites Discord dépassées par une donnée saisie : titre d'embed (256), champ (1 024), description (4 096), total d'un embed (6 000), libellé et valeur d'option de menu (100), 25 options, 5 lignes de modal, libellé de champ de modal (45), customId (100) ; dis ce qui casse (l'appel échoue, le message de suivi n'est plus mis à jour, la facture n'est pas postée) ;
- les valeurs numériques saisies dans un modal (prix, poids, quantité, livraison, pourcentage de réduction, capacité de camion) : négatif, zéro, décimal avec virgule, NaN, Infinity, très grand nombre, pourcentage au-delà de 100 ;
- les dates d'absence (parseFrenchDate) : 31/02, 29/02 hors année bissextile, fin avant début, date passée, fuseau horaire qui décale le jour ;
- les fichiers envoyés (photo d'article, bannière, pièces jointes de candidature) : type contrôlé sur le seul nom ou content-type déclaré, taille vérifiée avant et pendant le téléchargement, fichier pris dans un message d'un autre membre que celui qui a cliqué, adresse téléchargée qui n'est pas celle du CDN de Discord ;
- les noms et clés de fichiers construits depuis une donnée (localImageStorage, cdnStorage) : ../, caractères spéciaux, collision entre deux guildes ou deux articles ;
- les customId parsés par slice ou split : un identifiant qui contient lui-même « : », un type de log de monitoring hors de la liste attendue casté sans vérification (as MonitoringLogType) ;
- les messages lus par le bot (messageCreate) : salon de monitoring dans lequel un membre ou un autre bot que le webhook FiveM peut poster un faux log, embeds multiples, embed sans champ jobId ;
- les liens affichés depuis une donnée saisie (bannière, photo, profil boutique) : adresse non https ou hors du CDN acceptée ;
- les textes Markdown d'un membre (lien masqué, titre, spoiler) qui changent le sens d'une facture ou d'un récapitulatif.
```

## 3. Webhooks et intégrations

```
Audite uniquement ce que le bot envoie ou lit à l'extérieur de Discord : webhooks sortants (src/services/webhookDispatcher.ts, webhookSubscriptionService.ts), synchronisation Google Sheets (sheetSyncService.ts), stockage d'images (src/utils/cdnStorage.ts, imageAttachment.ts), rattrapage du monitoring (monitoringCursor*.ts, monitoringReplayService.ts).
Cherche :
- l'adresse d'un webhook ou d'une feuille acceptée sans contrôle : http au lieu de https, hôte interne (localhost, 127.0.0.1, db, 169.254.169.254, adresses privées, nom résolu vers une adresse privée), redirection suivie vers un hôte interne ; le bot servirait de relais vers le réseau Docker ou le VPS ;
- la signature : HMAC calculé sur exactement le corps envoyé, secret généré avec assez d'entropie (randomBytes), secret ou corps signé écrit dans un journal, secret conservé dans WebhookDeliveryAttempt après la suppression ou la rotation de l'abonnement ;
- les livraisons : délai maximal sur chaque fetch, corps de réponse non lu qui garde la connexion ouverte, classement réessayable / définitif (réseau, 5xx, 429, 4xx, 401/403), file de relance qui renvoie un corps périmé ou envoie deux fois la même livraison (relance pendant un envoi immédiat, deux passes simultanées, deux instances du bot) ;
- le contrat avec le site : compare les champs de chaque payload (absence.updated, order.updated, recruitment.updated, monitoring.*, custom) à ce que décrit le README ; signale tout champ décrit absent, renommé ou de type différent, et tout changement de forme qui casserait un site déjà déployé ;
- l'idempotence vue du site : un même événement renvoyé (relance, rattrapage, double clic) porte-t-il de quoi le reconnaître (identifiant stable, messageId et embedIndex pour le monitoring) ; ordre des événements d'un même objet (statut ancien reçu après un plus récent) ;
- le rattrapage du monitoring : curseur avancé avant l'acquittement, message sauté entre deux pages, limite d'âge et d'échecs, salon reconfiguré pendant un rattrapage, reconnexion qui lance deux rattrapages du même salon en parallèle, droits Discord manquants ;
- la synchronisation Google Sheets : ligne envoyée deux fois ou perdue (lignes supprimées, insérées au milieu, en-têtes modifiés, échec d'envoi après mise à jour de lastRowCount), feuille énorme chargée en entier en mémoire, CSV mal formé (guillemets, retours à la ligne dans une cellule), réponse HTML de connexion Google prise pour un CSV ;
- le CDN : jeton envoyé ailleurs que vers storage.fbfa.fr, délai maximal, erreur traitée, fichier laissé sur le CDN quand l'écriture en base échoue ou quand l'article, la bannière ou la candidature est supprimé ;
- le comportement quand un service appelé est lent, coupé ou répond une erreur : interaction Discord qui expire (3 s sans réponse ni deferReply), boucle de nouvelles tentatives, journal inondé.
```

## 4. Fiabilité, ressources et déploiement

```
Audite uniquement la fiabilité en exploitation et la consommation de ressources.
Cherche :
- les rejets de promesse non attrapés qui arrêtent le processus : handler appelé sans `return await` dans le routeur de interactionCreate.ts, tâche de setInterval sans catch (relances de webhooks, Google Sheets, purge), appel lancé sans await dans un événement (channelCreate, messageCreate, ready), absence de process.on("unhandledRejection") ;
- les interactions qui dépassent les 3 s de Discord sans deferReply (téléchargement d'images, parcours de l'historique d'un salon, envoi de webhooks, génération de facture) puis échouent sur « Unknown interaction » ; une réponse envoyée deux fois (reply après deferReply ou update) ;
- les courses : deux clics rapprochés (Marquer payée, Valider la commande, J'ai terminé d'envoyer mes fichiers, Accepter une absence) qui passent tous deux un contrôle « déjà fait » lu hors transaction ; création concurrente sur une contrainte unique (P2002) non gérée ; cache en mémoire (getGuildConfig) non invalidé après une écriture ou incohérent si deux instances tournent ;
- les limites de débit de Discord : démarrage qui rafraîchit tous les panneaux de toutes les guildes d'un coup, rattrapage qui relit beaucoup d'historique, suppression de messages en série ;
- la mémoire face aux 512 Mo du conteneur : images gardées en Buffer (3 × 8 Mo par candidature, plusieurs candidatures à la fois), historique de salon chargé en entier, caches discord.js (membres, messages), feuille CSV lue en entier ;
- la base : tables qui grossissent sans purge (WebhookDeliveryAttempt abandonnées, Ticket, ServiceOrder, AbsenceRequest, MonitoringEvent hors guilde suivie), requêtes sans index sur les colonnes filtrées ou triées, requête en base par ligne d'une liste au lieu d'un `in` ou d'un include, données d'une guilde que le bot a quittée jamais nettoyées ;
- les migrations : non commitées, destructrices sans reprise des données (DROP d'une colonne ou d'une valeur d'enum encore utilisée), différence entre schema.prisma et la dernière migration ;
- le démarrage : variable manquante détectée tôt (src/config/env.ts) avec un message clair, `prisma migrate deploy` en échec qui fait redémarrer le conteneur en boucle, tâches périodiques démarrées deux fois (ready reçu plusieurs fois) ;
- l'arrêt : SIGTERM non géré (docker compose down, mise à jour) qui coupe une livraison de webhook ou une écriture en cours sans la remettre en file ;
- le déploiement : docker-compose.yml (limite mémoire, aucun port publié, mot de passe Postgres obligatoire, sauvegarde de db_data restaurable), Dockerfile (utilisateur non root, /app/data inscriptible, openssl, prisma présent dans l'image finale), journaux bornés ;
- les tâches périodiques qui peuvent se chevaucher (pas de verrou « en cours ») ou rester bloquées sur les mêmes lignes en échec en tête de file.
```

## 5. Documentation et conventions du projet

```
Vérifie uniquement que le code, la documentation et les conventions propres à ce dépôt restent alignés.
Cherche :
- une fonctionnalité, un bouton, un événement de webhook, une variable d'environnement, une table ou une commande ajoutée, modifiée ou retirée sans mise à jour du README, de .env.example ou de docs/privacy.html ; à l'inverse, une phrase de la documentation qui décrit un comportement, une donnée collectée ou un réglage qui n'existe plus ;
- le schéma Zod de src/config/env.ts face à .env.example et à docker-compose.yml (variable lue par le code mais jamais transmise au conteneur, ou l'inverse) ;
- les commentaires qui renvoient à du code, des fichiers ou des tables qui n'existent plus (renommage, fonctionnalité retirée comme la FAQ, /stock, l'escalade ou la facture en image), ou qui racontent une modification passée au lieu de décrire l'invariant actuel ;
- le code mort : fonctions, constantes, exports, handlers ou customId jamais déclenchés, branches pour un type de ticket qui n'existe plus ;
- chaque valeur de PanelMessageKey a sa fonction refresh*PanelMessage dans REFRESH_BY_KEY (sinon un message déjà posté ne se met pas à jour au redémarrage) ;
- chaque handler du routeur de interactionCreate.ts est appelé avec `return await` ;
- la convention des boutons du panneau : réglage unique qui bascule entre « Définir X » (vert) et « Retirer X » (rouge) selon l'état, bouton « Ajouter X » en bleu (Primary) ; un réglage sans moyen de le retirer ;
- un texte affiché dans Discord sans ses accents français ;
- un fichier de test temporaire (src/scratch-test-*.ts) ou un fichier de travail laissé dans le dépôt ;
- une logique pure et risquée (analyse des logs de monitoring, calcul de commande, numérotation de facture, curseur de rattrapage) sans test dans test/ ;
- un identifiant Discord, une adresse ou un jobId écrit en dur dans le code au lieu d'être réglé depuis le panneau.
```

## 6. Ergonomie Discord

```
Audite l'expérience des membres et du staff dans Discord : panneau d'administration (src/services/panelService.ts), messages de ticket, de commande, de candidature et d'absence, réponses éphémères (src/events/interactionCreate.ts, src/services/*LogService.ts). Le staff n'est pas technique : c'est la grille de cet audit.
Cherche :
- un clic qui ne reçoit aucune réponse visible (interaction non acquittée, échec silencieux journalisé seulement), ou une réponse publique là où elle devrait être éphémère (erreur, confirmation de réglage) et inversement ;
- un message d'erreur qui affiche un message technique, ou qui ne dit pas quoi faire (quel bouton, quel rôle demander, quelle permission donner au bot) ;
- un état vide sans piste pour commencer (catalogue vide, aucune question, aucun webhook, recrutements fermés) ;
- un bouton qui reste cliquable alors que l'action n'a plus de sens (commande déjà payée, candidature déjà soumise, absence déjà traitée) et dont le clic ne l'explique pas ;
- un message de suivi qui ne reflète pas l'état réel après une action (statut, payé, recruteur, total) ou qui est reposté au lieu d'être édité en place ;
- un menu tronqué sans le dire au-delà de 25 options (articles, webhooks, rôles), un libellé coupé à 100 caractères qui rend deux options indiscernables ;
- les textes : bouton qui ne nomme pas l'action (« OK », « Confirmer »), bouton rouge pour une action non destructive, même chose nommée différemment d'un panneau à l'autre, terme inventé, période nommée en relatif (« hier »), accents manquants ;
- les formats incohérents d'un message à l'autre : montants (séparateur de milliers, devise), dates (JJ/MM/AAAA), durées, mentions de membres ou pseudos bruts ;
- une étape en plusieurs temps (photo envoyée après un clic, fichiers de candidature) dont la consigne n'est pas affichée au bon moment, ou qui attend sans limite si la personne ne fait rien ;
- un message de panneau qui ne s'explique pas seul (à quoi sert ce bouton, ce qui est réglé actuellement).
Ici, le scénario de défaillance est : quel membre (candidat, client, staff, admin) et quel geste → ce qu'il ne peut pas faire, ne comprend pas, ou croit avoir fait alors que rien ne s'est passé.
```

## 7. Argent et données personnelles

```
Audite uniquement les calculs financiers (commandes, factures, monitoring des ventes et factures) et les données personnelles (candidatures, pièces jointes, absences, profil boutique, identifiants Discord).
Cherche :
- les calculs de commande (src/services/orderService.ts, orderLogService.ts) : unité des prix (entiers, centimes, flottants), arrondi de la réduction en pourcentage, ordre réduction / livraison, total négatif ou nul, quantité nulle ou négative, écart entre le total affiché sur le message de commande, celui de la facture et celui envoyé dans order.updated ;
- le poids total et le nombre de camions : arrondi au camion supérieur, articles sans poids mélangés aux autres, capacité nulle ;
- la numérotation des factures : incrément atomique de lastInvoiceNumber, numéro consommé deux fois (double clic sur Marquer payée, facture régénérée), numéro sauté quand l'envoi échoue après l'incrément ;
- les changements a posteriori : prix d'article modifié ou article retiré du catalogue après une commande (la commande garde-t-elle le prix au moment de l'achat), article ajouté ou retiré par le staff après paiement ;
- le monitoring des ventes et factures (monitoringParsers.ts) : montant ou taxe mal lu (séparateur de milliers, virgule décimale, devise), même log compté deux fois (rejeu, embeds multiples), log d'une autre entreprise (jobId) pris en compte ;
- le ledger de coffre : stockAfter faux quand deux mouvements arrivent en même temps ou dans le désordre, coffre identifié par une position qui varie ;
- les données personnelles : réponses de candidature, pièces jointes, motif d'absence, RIB et téléphone du profil boutique, identifiants et pseudos Discord ; envoyées dans un webhook, un message public ou un journal sans en avoir besoin ; visibles par des membres qui ne devraient pas les voir (salon de suivi par défaut = salon du ticket) ;
- la conservation : chaque durée annoncée dans docs/privacy.html et le README appliquée par retentionService.ts, et l'inverse ; fichiers sur le CDN ou sur disque laissés après la purge de leur ligne en base ; données d'un candidat ou d'un client gardées sans limite (RecruitmentAnswer, OrderItemAnswer, AbsenceRequest) sans que la page de confidentialité le dise ;
- une donnée rattachée à une personne par un nom qu'elle peut changer (pseudo, nom RP) plutôt que par son identifiant Discord ;
- une opération qui ne doit survenir qu'une fois (paiement, facture, acceptation d'une candidature et attribution du rôle) sans contrainte d'unicité ni transaction : deux requêtes presque simultanées passeraient toutes les deux le contrôle « déjà fait ».
```
