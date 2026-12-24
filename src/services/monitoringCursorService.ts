import type { MonitoringLogType } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { logger } from "../utils/logger.js";
import { AttenteRattrapage, FileParCle, SuiviSalon, type Issue } from "./monitoringCursorCore.js";

/**
 * Curseur de rattrapage des salons de monitoring dont les messages DOIVENT arriver au site : ventes, factures, coffres.
 * Les autres types (service, recrutement) n'en ont pas : leurs effets de bord (role « en service ») ne se rejouent
 * pas sans risque.
 *
 * Invariant : le curseur n'est ecrit qu'APRES l'acquittement du site (coffres : apres l'ecriture au journal, dont
 * l'envoi se charge ensuite, voir coffreEnvoi.ts) (voir monitoringCursorCore.ts). Le coeur
 * pur (ordre, avancement, echecs) est teste a part ; ce fichier ne fait que la base et la memoire.
 */

export const TYPES_SUIVIS: ReadonlySet<MonitoringLogType> = new Set<MonitoringLogType>(["SALE", "INVOICE", "SAFE"]);

/** Une file par salon : messages en direct et rattrapage y passent tous, donc dans l'ordre et un a la fois. */
export const filesSalons = new FileParCle();

/** Rattrapage en attente (leve au demarrage et a chaque coupure, voir monitoringReplayService.ts). */
export const attente = new AttenteRattrapage();

/** Etat en memoire par salon (un identifiant de salon est unique sur tout Discord). Lu et modifie dans la file du salon. */
const suivis = new Map<string, SuiviSalon>();

/** Position enregistree, ou null si ce salon n'a encore aucun curseur. */
export async function lireCurseur(guildId: string, channelId: string): Promise<bigint | null> {
  const ligne = await prisma.monitoringCursor.findUnique({ where: { guildId_channelId: { guildId, channelId } } });
  return ligne?.lastMessageId ?? null;
}

/** Suivi du salon (a appeler DANS sa file). Sans curseur en base : 0, tout message sera traite. */
export async function suiviDuSalon(guildId: string, channelId: string): Promise<SuiviSalon> {
  let suivi = suivis.get(channelId);
  if (!suivi) {
    suivi = new SuiviSalon((await lireCurseur(guildId, channelId)) ?? 0n);
    suivis.set(channelId, suivi);
  }
  return suivi;
}

/**
 * Ecrit la position, seulement si elle est plus grande que celle en base (jamais de recul, meme si deux ecritures
 * se croisent). `updateMany` conditionnel ; s'il ne touche rien, la ligne n'existe pas encore (ou est deja plus
 * loin) : `createMany` ignore alors le doublon.
 */
export async function persisterCurseur(guildId: string, channelId: string, id: bigint): Promise<void> {
  const { count } = await prisma.monitoringCursor.updateMany({
    where: { guildId, channelId, lastMessageId: { lt: id } },
    data: { lastMessageId: id },
  });
  if (count === 0) {
    await prisma.monitoringCursor.createMany({ data: [{ guildId, channelId, lastMessageId: id }], skipDuplicates: true });
  }
}

/**
 * Traite UN message en direct d'un salon suivi, dans la file du salon : saute ce que le curseur couvre deja
 * (rattrapage et direct peuvent voir le meme), traite, puis seulement ensuite avance le curseur.
 * Une exception du traitement vaut « echec » : le curseur ne bouge pas.
 * `memeCouvert` (coffres) : traite aussi un message deja relu. Le journal ecarte ce qu'il a deja, et la relecture
 * laisse l'armurerie au direct.
 */
export function suivreMessage(guildId: string, channelId: string, messageId: string, traiter: () => Promise<Issue>, memeCouvert = false): Promise<void> {
  return filesSalons.enfiler(channelId, async () => {
    const suivi = await suiviDuSalon(guildId, channelId);
    if (!memeCouvert && suivi.dejaCouvert(messageId)) return;

    let issue: Issue;
    try {
      issue = await traiter();
    } catch (error) {
      logger.error(`Echec du traitement du message ${messageId} du salon ${channelId} (curseur inchange)`, error);
      issue = "echec";
    }

    // rattrapage pas encore passe sur ce salon : le curseur resterait au-dela de messages encore a rattraper
    if (attente.enAttente(channelId)) return;

    const nouvelle = suivi.enregistrer(messageId, issue);
    if (nouvelle === null) {
      if (issue === "echec") logger.warn(`Message ${messageId} (salon ${channelId}) non acquitte : le curseur reste avant lui, il sera rejoue au prochain rattrapage`);
      return;
    }
    try {
      await persisterCurseur(guildId, channelId, nouvelle);
    } catch (error) {
      // pas grave : au pire un rejeu au prochain demarrage, que le site ecarte
      logger.error(`Ecriture du curseur du salon ${channelId} impossible (rejeu possible au prochain demarrage)`, error);
    }
  });
}

/** Oublie l'etat en memoire d'un salon (releve depuis la base au prochain message). */
export function oublierSuivi(channelId: string): void {
  suivis.delete(channelId);
}

/** Oublie le curseur d'un salon (salon reconfigure ou retire) : le prochain demarrage repart de son dernier message. */
export async function supprimerCurseur(guildId: string, channelId: string): Promise<void> {
  oublierSuivi(channelId);
  await prisma.monitoringCursor.deleteMany({ where: { guildId, channelId } });
}

/** Supprime les curseurs dont le salon n'est plus configure comme salon suivi. */
export async function purgerCurseursOrphelins(salons: { guildId: string; channelId: string }[]): Promise<number> {
  const valides = new Set(salons.map((s) => `${s.guildId}:${s.channelId}`));
  // une heure de marge : le curseur d'un salon qu'on ajoute est ecrit juste avant le salon
  const lignes = await prisma.monitoringCursor.findMany({ where: { updatedAt: { lt: new Date(Date.now() - 3600_000) } } });
  let supprimes = 0;
  for (const ligne of lignes) {
    if (valides.has(`${ligne.guildId}:${ligne.channelId}`)) continue;
    await supprimerCurseur(ligne.guildId, ligne.channelId);
    supprimes++;
  }
  return supprimes;
}
