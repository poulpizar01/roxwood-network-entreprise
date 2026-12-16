import { Events } from "discord.js";
import { env } from "./config/env.js";
import { client } from "./client.js";
import { onReady } from "./events/ready.js";
import { onGuildCreate } from "./events/guildCreate.js";
import { onGuildDelete } from "./events/guildDelete.js";
import { onChannelCreate } from "./events/channelCreate.js";
import { onChannelDelete } from "./events/channelDelete.js";
import { onChannelUpdate } from "./events/channelUpdate.js";
import { onMessageCreate } from "./events/messageCreate.js";
import { onMessageReactionAdd } from "./events/messageReactionAdd.js";
import { onInteractionCreate } from "./events/interactionCreate.js";
import { logger } from "./utils/logger.js";
import { prisma } from "./db/prisma.js";
import { arreterWebhooks } from "./services/webhookDispatcher.js";

// Point d'entree du bot : branche chaque evenement Discord ecoute sur son handler dedie
// (un fichier par evenement dans src/events/), puis se connecte a la gateway Discord.

/**
 * Filet de securite : le client discord.js active `captureRejections`, donc toute promesse
 * rejetee et non rattrapee dans un listener d'evenement (ex: un handler d'interaction qui
 * plante) est convertie en evenement `error` sur le client. Sans listener dessus, EventEmitter
 * la relance en exception non geree et **tue tout le process** (donc le bot pour toutes les
 * guildes) au lieu de simplement rater cette interaction. On logge et on continue.
 */
client.on(Events.Error, (error) => {
  logger.error("Erreur non geree sur le client Discord", error);
});

/** Rejet hors listener discord.js : on journalise sans quitter, pour ne pas couper le bot de toutes les guildes. */
process.on("unhandledRejection", (reason) => {
  logger.error("Promesse rejetee non geree", reason);
});

if (env.NODE_ENV === "production" && !env.CDN_TOKEN) {
  logger.warn("CDN_TOKEN absent en production : les images seront stockees localement et perdues au prochain deploiement");
}

/** SIGTERM (docker stop) / SIGINT : ferme Discord et la base proprement, sortie forcee apres 20 s. */
let arretEnCours = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (arretEnCours) return;
    arretEnCours = true;
    logger.info(`${signal} recu, arret du bot`);
    setTimeout(() => process.exit(1), 20_000).unref();
    void (async () => {
      await arreterWebhooks(10_000).catch((e) => logger.error("Echec de l'arret des webhooks", e));
      await Promise.resolve(client.destroy()).catch((e) => logger.error("Echec client.destroy", e));
      await prisma.$disconnect().catch((e) => logger.error("Echec prisma.$disconnect", e));
      process.exit(0);
    })();
  });
}

/** Une seule fois au demarrage : enregistre les commandes slash, rafraichit les panneaux et lance les jobs de fond (rattrapage du monitoring, synchros Sheets, purge). */
client.once(Events.ClientReady, onReady);
/** Le bot quitte / rejoint une guilde : date de depart enregistree, purge differee de 30 jours. */
client.on(Events.GuildDelete, onGuildDelete);
client.on(Events.GuildCreate, onGuildCreate);
/** Nouveau canal cree : detecte l'ouverture d'un ticket si sa categorie est suivie. */
client.on(Events.ChannelCreate, onChannelCreate);
/** Canal supprime : signal principal de fermeture d'un ticket suivi. */
client.on(Events.ChannelDelete, onChannelDelete);
/** Canal modifie (ex: renomme) : signal secondaire de fermeture d'un ticket suivi. */
client.on(Events.ChannelUpdate, onChannelUpdate);
/** Nouveau message : salons de monitoring, detection de la 1ere reponse staff, nettoyage des messages de bots. */
client.on(Events.MessageCreate, onMessageCreate);
/** Reaction ajoutee : la poubelle sur un message dedie du panneau le supprime. */
client.on(Events.MessageReactionAdd, onMessageReactionAdd);
/** Toute interaction (commande slash, bouton, menu, modal) : routee vers le bon handler. */
client.on(Events.InteractionCreate, onInteractionCreate);

client.login(env.DISCORD_TOKEN).catch((error) => {
  logger.error("Echec de connexion du bot", error);
  process.exit(1);
});
