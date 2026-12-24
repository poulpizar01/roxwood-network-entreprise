import { PermissionFlagsBits, type Client } from "discord.js";
import { prisma } from "../db/prisma.js";
import { describeSubscription } from "./webhookDispatcher.js";

/** Etat des coffres montre dans le panneau Monitoring : salons illisibles, dernier log lu, logs qu'un site n'a pas encore acceptes. */

const heure = (date: Date) => `<t:${Math.floor(date.getTime() / 1000)}:R>`;

export type Acces = "ok" | "supprime" | "illisible";

/** Une ligne par salon, ceux qui posent probleme d'abord (la liste est coupee a 1024 caracteres). */
export function lignesSalons(salons: { channelId: string; acces: Acces; dernier: Date | null }[]): string[] {
  const texte = { supprime: "⚠️ salon supprimé, retirez ce coffre", illisible: "⚠️ donnez au bot « Voir le salon » et « Voir l'historique des messages »" };
  return [...salons]
    .sort((a, b) => Number(a.acces === "ok") - Number(b.acces === "ok"))
    .map(({ channelId, acces, dernier }) => `<#${channelId}> : ${acces === "ok" ? (dernier ? `dernier log lu ${heure(dernier)}` : "aucun log lu") : texte[acces]}`);
}

export async function etatSalons(client: Client, channelIds: string[]): Promise<string[]> {
  const derniers = await prisma.monitoringSafeLog.groupBy({ by: ["salonId"], where: { salonId: { in: channelIds } }, _max: { createdAt: true } });
  return lignesSalons(channelIds.map((channelId) => {
    const salon = client.channels.cache.get(channelId);
    const lisible = salon && !salon.isDMBased() && client.user && salon.permissionsFor(client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]);
    return { channelId, acces: !salon ? "supprime" : lisible ? "ok" : "illisible", dernier: derniers.find((d) => d.salonId === channelId)?._max.createdAt ?? null };
  }));
}

/** Une ligne par site abonne aux coffres. */
export async function etatEnvois(guildId: string): Promise<string[]> {
  const abonnements = await prisma.webhookSubscription.findMany({ where: { guildId, eventType: "monitoring.storage", enabled: true }, orderBy: { createdAt: "asc" } });
  return Promise.all(abonnements.map(async (abonnement) => {
    const { _count, _min } = await prisma.monitoringSafeLog.aggregate({
      where: { guildId, id: { gt: abonnement.coffreCurseur }, etat: { not: "armurerie" } }, _count: true, _min: { createdAt: true },
    });
    const site = `\`${describeSubscription(abonnement)}\` → ${new URL(abonnement.url).host}`;
    return _count > 0 && _min.createdAt ? `${site} : ⚠️ ${_count} log(s) en attente, le plus ancien ${heure(_min.createdAt)}` : `${site} : à jour`;
  }));
}
