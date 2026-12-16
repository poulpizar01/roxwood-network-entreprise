import { Events, PermissionFlagsBits, type Client, type Message } from "discord.js";
import { prisma } from "../db/prisma.js";
import { logger } from "../utils/logger.js";
import { getGuildConfig } from "./guildConfigService.js";
import { rattraper, type Issue } from "./monitoringCursorCore.js";
import {
  TYPES_SUIVIS,
  attente,
  filesSalons,
  lireCurseur,
  oublierSuivi,
  persisterCurseur,
  purgerCurseursOrphelins,
  suiviDuSalon,
} from "./monitoringCursorService.js";
import { traiterMessageSuivi } from "./monitoringService.js";

/**
 * Rattrapage des salons de ventes et de factures : relit ce qui suit le curseur et le renvoie au site, pour
 * qu'une coupure du bot (ou de sa connexion a Discord) ne fasse pas perdre de ventes. Le site ecarte ce qu'il a
 * deja recu (identifiant calcule sur l'heure du log) : un message rejoue en trop est sans effet.
 *
 * Quand : au demarrage, et a chaque reconnexion complete a la passerelle Discord (une reprise courte, elle, est
 * rejouee par Discord lui-meme).
 */

/** Plus vieux que 3 jours, on saute le message : le site range un log de plus de 4 jours a l'heure du rejeu (3 j = marge d'un jour). */
const AGE_MAX_MS = 3 * 24 * 3600 * 1000;
/** Site en panne : apres ce nombre d'echecs de suite, inutile d'envoyer le reste, le prochain demarrage reprendra. */
const ECHECS_MAX = 3;
const TAILLE_PAGE = 100;

let enCours = false;
let relancer = false;

async function rattraperSalon(client: Client<true>, guildId: string, channelId: string, generation: number): Promise<void> {
  try {
    await rattraperSalonSansAttente(client, guildId, channelId);
  } finally {
    attente.salonFait(channelId, generation); // le direct peut de nouveau ecrire le curseur de ce salon
  }
}

async function rattraperSalonSansAttente(client: Client<true>, guildId: string, channelId: string): Promise<void> {
  const config = await getGuildConfig(guildId);
  if (!config?.monitoringJobId) {
    logger.info(`Rattrapage ignore pour le salon ${channelId} : aucun metier de monitoring configure sur la guilde ${guildId}`);
    return;
  }

  const canal = await client.channels.fetch(channelId).catch(() => null);
  if (!canal || canal.isDMBased() || !canal.isTextBased()) {
    logger.warn(`Rattrapage ignore : salon ${channelId} introuvable ou illisible (guilde ${guildId})`);
    return;
  }
  const droits = canal.permissionsFor(client.user);
  if (!droits?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
    logger.error(`Rattrapage impossible dans le salon ${channelId} : le bot a besoin des droits « Voir le salon » et « Voir l'historique des messages » (curseur inchange)`);
    return;
  }

  await filesSalons.enfiler(channelId, async () => {
    // premier demarrage pour ce salon : on repart de son dernier message, sans rien rejouer
    if ((await lireCurseur(guildId, channelId)) === null) {
      const dernier = (await canal.messages.fetch({ limit: 1 })).first();
      if (dernier) {
        await persisterCurseur(guildId, channelId, BigInt(dernier.id));
        oublierSuivi(channelId);
        logger.info(`Curseur du salon ${channelId} cree sur son dernier message (${dernier.id}) : rien a rattraper`);
      }
      return;
    }

    // suivi neuf (position relue en base) : un echec ancien ne doit pas bloquer le curseur pour toute la vie du processus
    oublierSuivi(channelId);
    const suivi = await suiviDuSalon(guildId, channelId);
    const bilan = await rattraper<Message<true>>({
      suivi,
      maintenant: Date.now(),
      ageMaxMs: AGE_MAX_MS,
      echecsMax: ECHECS_MAX,
      page: async (apresId) => [...(await canal.messages.fetch({ after: apresId, limit: TAILLE_PAGE })).values()] as Message<true>[],
      traiter: async (message): Promise<Issue> => {
        try {
          return await traiterMessageSuivi(message, true);
        } catch (error) {
          logger.error(`Rattrapage : echec du traitement du message ${message.id} (salon ${channelId})`, error);
          return "echec";
        }
      },
      persister: (id) => persisterCurseur(guildId, channelId, id),
    });

    if (bilan.traites > 0 || bilan.tropAnciens > 0 || bilan.interrompu) {
      logger.info(`Rattrapage du salon ${channelId} : ${bilan.traites} message(s) rejoue(s), ${bilan.tropAnciens} trop ancien(s) saute(s), ${bilan.echecs} non acquitte(s)`);
    }
    if (bilan.tropAnciens > 0) {
      logger.warn(`Rattrapage du salon ${channelId} : ${bilan.tropAnciens} message(s) de plus de 3 jours non rejoues (perdus pour le site)`);
    }
    if (bilan.interrompu) {
      logger.error(`Rattrapage du salon ${channelId} interrompu apres ${ECHECS_MAX} echecs de suite : le site est-il joignable ? Le prochain demarrage reprendra au meme point`);
    }
  });
}

/** Rattrape tous les salons de ventes et de factures configures. Un seul rattrapage a la fois. */
export async function rattraperTousLesSalons(client: Client<true>): Promise<void> {
  if (enCours) {
    relancer = true; // reconnexion pendant un rattrapage : une nouvelle passe suivra
    return;
  }
  enCours = true;
  try {
    do {
      relancer = false;
      const generation = attente.lever();
      try {
        const salons = await prisma.monitoringChannelConfig.findMany({ where: { type: { in: [...TYPES_SUIVIS] } } });
        const orphelins = await purgerCurseursOrphelins(salons);
        if (orphelins > 0) logger.info(`${orphelins} curseur(s) de salon(s) qui ne sont plus configures supprime(s)`);

        for (const salon of salons) {
          try {
            await rattraperSalon(client, salon.guildId, salon.channelId, generation);
          } catch (error) {
            logger.error(`Echec du rattrapage du salon ${salon.channelId} (guilde ${salon.guildId})`, error);
          }
        }
      } catch (error) {
        logger.error("Echec du rattrapage des salons de monitoring", error);
      }
      attente.passeFinie(generation);
    } while (relancer);
  } finally {
    enCours = false;
  }
}

/** A appeler une fois, quand le bot est pret : rattrape maintenant, puis a chaque reconnexion complete. */
export function demarrerRattrapage(client: Client<true>): void {
  void rattraperTousLesSalons(client);
  // des la coupure, le direct n'ecrit plus le curseur jusqu'a ce que le rattrapage ait relu le salon
  client.on(Events.ShardDisconnect, () => void attente.lever());
  client.on(Events.ShardReconnecting, () => void attente.lever());
  // une reprise (RESUME) n'emet pas ShardReady : sans cette passe, l'attente levee ci-dessus ne serait jamais rebaissee
  for (const evenement of [Events.ShardReady, Events.ShardResume] as const) {
    client.on(evenement, () => {
      void rattraperTousLesSalons(client);
    });
  }
}
