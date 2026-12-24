import { Events, PermissionFlagsBits, SnowflakeUtil, type Client, type Message } from "discord.js";
import type { MonitoringLogType } from "@prisma/client";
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
import { WEBHOOK_EVENT_BY_TYPE, traiterMessageSuivi } from "./monitoringService.js";

/**
 * Rattrapage des salons de ventes, de factures et de coffres : relit ce qui suit le curseur et le renvoie au site, pour
 * qu'une coupure du bot (ou de sa connexion a Discord) ne fasse pas perdre de ventes. Le site ecarte ce qu'il a
 * deja recu (identifiant calcule sur l'heure du log) : un message rejoue en trop est sans effet.
 *
 * Coffres : relus sans limite d'age, meme sans heure dans le log (le journal ecarte ce qui y est deja).
 *
 * Quand : au demarrage, a chaque reconnexion complete a la passerelle Discord (une reprise courte, elle, est
 * rejouee par Discord lui-meme), et toutes les 10 minutes : c'est ce qui renvoie ce qu'un site en panne a refuse.
 */

/** Plus vieux que 3 jours, on saute le message : le site range un log de plus de 4 jours a l'heure du rejeu (3 j = marge d'un jour). */
const AGE_MAX_MS = 3 * 24 * 3600 * 1000;
/** Site en panne : apres ce nombre d'echecs de suite, inutile d'envoyer le reste, la passe suivante reprendra. */
const ECHECS_MAX = 3;
const PASSE_MS = 10 * 60_000;
const TAILLE_PAGE = 100;

let enCours = false;
let relancer = false;

type SalonSuivi = { guildId: string; channelId: string; type: MonitoringLogType; supplementaire?: boolean };

/** Renvoie false si le salon n'a pas pu etre relu. */
async function rattraperSalon(client: Client<true>, { guildId, channelId, type, supplementaire }: SalonSuivi): Promise<boolean> {
  const config = await getGuildConfig(guildId);
  if (!supplementaire && !config?.monitoringJobId) {
    logger.info(`Rattrapage ignore pour le salon ${channelId} : aucun metier de monitoring configure sur la guilde ${guildId}`);
    return false;
  }
  // ventes et factures sans site abonne : rien ne peut etre acquitte, inutile de relire
  if (type !== "SAFE" && !(await prisma.webhookSubscription.findFirst({ where: { guildId, eventType: WEBHOOK_EVENT_BY_TYPE[type], enabled: true } }))) return false;

  const canal = await client.channels.fetch(channelId).catch(() => null);
  if (!canal || canal.isDMBased() || !canal.isTextBased()) {
    logger.warn(`Rattrapage ignore : salon ${channelId} introuvable ou illisible (guilde ${guildId})`);
    return false;
  }
  const droits = canal.permissionsFor(client.user);
  if (!droits?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
    logger.error(`Rattrapage impossible dans le salon ${channelId} : le bot a besoin des droits « Voir le salon » et « Voir l'historique des messages » (curseur inchange)`);
    return false;
  }

  await filesSalons.enfiler(channelId, async () => {
    // premier demarrage pour ce salon : on repart de son dernier message, sans rien rejouer
    if ((await lireCurseur(guildId, channelId)) === null) {
      // salon vide : l'instant present, sinon le premier message recu pendant une coupure serait pris pour le depart
      const depart = (await canal.messages.fetch({ limit: 1 })).first()?.id ?? SnowflakeUtil.generate().toString();
      await persisterCurseur(guildId, channelId, BigInt(depart));
      oublierSuivi(channelId);
      logger.info(`Curseur du salon ${channelId} cree sur son dernier message (${depart}) : rien a rattraper`);
      return;
    }

    // suivi neuf (position relue en base) : un echec ancien ne doit pas bloquer le curseur pour toute la vie du processus
    oublierSuivi(channelId);
    const suivi = await suiviDuSalon(guildId, channelId);
    const bilan = await rattraper<Message<true>>({
      suivi,
      maintenant: Date.now(),
      ageMaxMs: type === "SAFE" ? Infinity : AGE_MAX_MS,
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
      logger.error(`Rattrapage du salon ${channelId} interrompu apres ${ECHECS_MAX} echecs de suite : le site est-il joignable ? La prochaine passe reprendra au meme point`);
    }
  });
  return true;
}

/** Rattrape tous les salons suivis. Un seul rattrapage a la fois. */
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
        const salons: SalonSuivi[] = await prisma.monitoringChannelConfig.findMany({ where: { type: { in: [...TYPES_SUIVIS] } } });
        for (const s of await prisma.monitoringExtraSafeChannel.findMany()) salons.push({ ...s, type: "SAFE", supplementaire: true });
        const orphelins = await purgerCurseursOrphelins(salons);
        if (orphelins > 0) logger.info(`${orphelins} curseur(s) de salon(s) qui ne sont plus configures supprime(s)`);

        let tousRelus = true;
        for (const salon of salons) {
          try {
            // pas relu : il reste en attente, le direct ne doit pas porter le curseur au-dela des messages qui manquent
            if (await rattraperSalon(client, salon)) attente.salonFait(salon.channelId, generation);
            else tousRelus = false;
          } catch (error) {
            logger.error(`Echec du rattrapage du salon ${salon.channelId} (guilde ${salon.guildId})`, error);
            tousRelus = false;
          }
        }
        if (tousRelus) attente.passeFinie(generation);
      } catch (error) {
        logger.error("Echec du rattrapage des salons de monitoring", error);
      }
    } while (relancer);
  } finally {
    enCours = false;
  }
}

/** A appeler une fois, quand le bot est pret : rattrape maintenant, a chaque reconnexion complete, puis regulierement. */
export function demarrerRattrapage(client: Client<true>): void {
  void rattraperTousLesSalons(client);
  setInterval(() => void rattraperTousLesSalons(client), PASSE_MS).unref();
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
