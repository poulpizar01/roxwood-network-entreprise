import type { Client } from "discord.js";
import { prisma } from "../db/prisma.js";
import { deleteStoredImage } from "../utils/imageAttachment.js";
import { logger } from "../utils/logger.js";
import { forgetGuildConfig, setGuildLeftAt } from "./guildConfigService.js";

/**
 * Guilde quittee : le bot enregistre la date de depart (`GuildConfig.leftAt`), un retour dans le
 * delai remet tout a zero, et passe 30 jours toutes les donnees de la guilde sont supprimees.
 * Les cles etrangeres n'ont pas de cascade vers GuildConfig : la suppression est explicite.
 */

export const GUILD_PURGE_DELAY_DAYS = 30;
const PURGE_POLL_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Ids des guildes dont le depart date de plus de 30 jours (pur, teste). */
export function guildsDueForPurge(rows: { guildId: string; leftAt: Date | null }[], now: Date): string[] {
  const limit = now.getTime() - GUILD_PURGE_DELAY_DAYS * 24 * 60 * 60 * 1000;
  return rows.filter((r) => r.leftAt !== null && r.leftAt.getTime() < limit).map((r) => r.guildId);
}

/** Le bot vient de quitter la guilde (a ne pas appeler pour une panne Discord, `available === false`). */
export async function markGuildLeft(guildId: string): Promise<void> {
  await setGuildLeftAt(guildId, new Date());
  logger.info(`Guilde ${guildId} quittee : données conservées ${GUILD_PURGE_DELAY_DAYS} jours avant purge`);
}

/** Le bot est de retour : tout est conservé. */
export async function markGuildReturned(guildId: string): Promise<void> {
  const row = await prisma.guildConfig.findUnique({ where: { guildId }, select: { leftAt: true } });
  if (!row?.leftAt) return;
  await setGuildLeftAt(guildId, null);
  logger.info(`Guilde ${guildId} de retour : purge annulée, données conservées`);
}

/** Au demarrage : rattrape les departs/retours survenus pendant un arret. */
export async function syncGuildsAtStartup(client: Client<true>): Promise<void> {
  const rows = await prisma.guildConfig.findMany({ select: { guildId: true, leftAt: true } });
  for (const { guildId, leftAt } of rows) {
    const present = client.guilds.cache.has(guildId);
    if (!present && !leftAt) await markGuildLeft(guildId);
    else if (present && leftAt) await markGuildReturned(guildId);
  }
}

/** Supprime toutes les donnees d'une guilde ; `false` si une image n'a pas pu etre supprimee (reessai demain). */
async function purgeGuild(guildId: string, cutoff: Date): Promise<boolean> {
  const [attachments, items] = await Promise.all([
    prisma.recruitmentAttachment.findMany({ where: { application: { ticket: { guildId } } }, select: { id: true } }),
    prisma.catalogItem.findMany({ where: { guildId }, select: { id: true } }),
  ]);
  const keys = [
    `shop-banners/${guildId}`,
    ...attachments.map((a) => `recruitment-attachments/${a.id}`),
    ...items.map((i) => `catalog-items/${i.id}`),
  ];
  for (const key of keys) {
    if (!(await deleteStoredImage(key))) {
      logger.warn(`Purge de la guilde ${guildId} reportée : image ${key} non supprimée`);
      return false;
    }
  }

  // Enfants avant parents ; les tables liees par cascade (tentatives, SheetSync, reponses, lignes de commande,
  // champs de catalogue, mouvements de coffre) partent avec leur parent.
  const counts = await prisma.$transaction([
    prisma.webhookSubscription.deleteMany({ where: { guildId } }),
    prisma.ticket.deleteMany({ where: { guildId } }),
    prisma.recruitmentQuestion.deleteMany({ where: { guildId } }),
    prisma.catalogItem.deleteMany({ where: { guildId } }),
    prisma.panelMessage.deleteMany({ where: { guildId } }),
    prisma.absenceRequest.deleteMany({ where: { guildId } }),
    prisma.monitoringChannelConfig.deleteMany({ where: { guildId } }),
    prisma.monitoringExtraSafeChannel.deleteMany({ where: { guildId } }),
    prisma.monitoringEvent.deleteMany({ where: { guildId } }),
    prisma.monitoringSafe.deleteMany({ where: { guildId } }),
    prisma.monitoringSafeLog.deleteMany({ where: { guildId } }),
    prisma.monitoringCursor.deleteMany({ where: { guildId } }),
    prisma.ticketCategoryConfig.deleteMany({ where: { guildId } }),
    // Condition de date : si le bot est revenu entre-temps, rien n'est supprime
    prisma.guildConfig.deleteMany({ where: { guildId, leftAt: { lt: cutoff } } }),
  ]);
  forgetGuildConfig(guildId);
  logger.info(`Guilde ${guildId} purgée : ${counts.reduce((n, c) => n + c.count, 0)} lignes supprimées, ${keys.length} image(s) traitée(s)`);
  return true;
}

/** Purge les guildes quittees depuis plus de 30 jours. Une guilde en echec n'empeche pas les autres. */
export async function runGuildPurge(client: Client<true>): Promise<void> {
  const now = new Date();
  const rows = await prisma.guildConfig.findMany({ where: { leftAt: { not: null } }, select: { guildId: true, leftAt: true } });
  const cutoff = new Date(now.getTime() - GUILD_PURGE_DELAY_DAYS * 24 * 60 * 60 * 1000);
  for (const guildId of guildsDueForPurge(rows, now)) {
    try {
      if (client.guilds.cache.has(guildId)) await markGuildReturned(guildId);
      else await purgeGuild(guildId, cutoff);
    } catch (error) {
      logger.error(`Echec de la purge de la guilde ${guildId}`, error);
    }
  }
}

/** Purge une fois au demarrage puis une fois par jour. */
export function startGuildPurgePolling(client: Client<true>): void {
  const run = () => runGuildPurge(client).catch((error) => logger.error("Echec de la purge des guildes quittées", error));
  void run();
  setInterval(run, PURGE_POLL_INTERVAL_MS).unref();
}
