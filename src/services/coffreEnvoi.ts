import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { logger } from "../utils/logger.js";
import { attemptDelivery, suivre, type DeliveryResult } from "./webhookDispatcher.js";

/**
 * Envoi du journal des coffres aux sites abonnes a `monitoring.storage`. Chaque abonnement a sa position
 * (`coffreCurseur`) et recoit les logs un par un, dans l'ordre : elle n'avance qu'apres l'acceptation du site. Site en
 * panne : tout attend, sans limite de duree, et repart a la passe suivante. Un abonnement neuf part du log suivant.
 *
 * `sentAt` et la signature sont refaits a chaque essai (un site refuse un envoi de plus de 4 h). Un log peut donc
 * arriver deux fois si la reponse du site s'est perdue : il le reconnait a `messageId` + `embedIndex`.
 *
 * Les logs d'armurerie ne passent pas ici (envoi d'origine, `dispatchWebhook`) : leur site date un log sans heure
 * avec `sentAt`, le resigner le ferait compter deux fois.
 */
const TYPE = "monitoring.storage";
const PASSE_MS = 60_000;
const LOT = 50;
/** Refus propre au contenu d'un log (400, 413, 422) : apres ce delai, il est abandonne pour ne pas bloquer les suivants. */
const REFUS_MAX_MS = 60 * 60_000;

const premierRefus = new Map<string, { log: bigint; depuis: number }>();

function abandonner(abonnementId: string, log: bigint, resultat: DeliveryResult & { ok: false }): boolean {
  if (![400, 413, 422].includes(resultat.status ?? 0)) return false;
  const refus = premierRefus.get(abonnementId);
  if (refus?.log !== log) {
    premierRefus.set(abonnementId, { log, depuis: Date.now() });
    return false;
  }
  if (Date.now() - refus.depuis < REFUS_MAX_MS) return false;
  logger.error(`Log de coffre ${log} abandonne pour l'abonnement ${abonnementId} : refuse par le site depuis une heure (${resultat.error})`);
  return true;
}

async function vider(abonnementId: string): Promise<void> {
  for (;;) {
    const abonnement = await prisma.webhookSubscription.findFirst({ where: { id: abonnementId, eventType: TYPE, enabled: true } });
    if (!abonnement) return;
    const { guildId } = abonnement;
    const logs = await prisma.monitoringSafeLog.findMany({
      where: { guildId, id: { gt: abonnement.coffreCurseur }, etat: { not: "armurerie" } },
      orderBy: { id: "asc" },
      take: LOT,
    });
    if (logs.length === 0) return;
    for (const { id, payload } of logs) {
      const resultat = await attemptDelivery(abonnement, JSON.stringify({ guildId, eventType: TYPE, payload, sentAt: new Date().toISOString() }), TYPE);
      if (!resultat.ok && !abandonner(abonnementId, id, resultat)) return;
      await prisma.webhookSubscription.updateMany({ where: { id: abonnementId, coffreCurseur: { lt: id } }, data: { coffreCurseur: id } });
    }
  }
}

/** Envois en cours, un par abonnement ; `repasser` : un log est arrive entre-temps. */
const enCours = new Map<string, { repasser: boolean; fin: Promise<void> }>();

function envoyerA(abonnementId: string): Promise<void> {
  const deja = enCours.get(abonnementId);
  if (deja) {
    deja.repasser = true;
    return deja.fin;
  }
  const envoi = { repasser: true, fin: Promise.resolve() };
  enCours.set(abonnementId, envoi);
  envoi.fin = (async () => {
    try {
      while (envoi.repasser) {
        envoi.repasser = false;
        await vider(abonnementId);
      }
    } finally {
      enCours.delete(abonnementId);
    }
  })();
  return envoi.fin;
}

/** Envoie ce qui attend (d'un serveur, ou de tous). Ne leve jamais : ce qui n'est pas parti repart a la passe suivante. */
export async function envoyerCoffres(guildId?: string): Promise<void> {
  try {
    const abonnements = await prisma.webhookSubscription.findMany({ where: { guildId, eventType: TYPE, enabled: true }, select: { id: true } });
    await Promise.all(abonnements.map(({ id }) => suivre(envoyerA(id))));
  } catch (error) {
    logger.error("Echec de l'envoi des logs de coffre (nouvel essai dans une minute)", error);
  }
}

/** Position de depart d'un nouvel abonnement : rien de ce qui precede sa creation ne lui est envoye. */
export async function positionDepart(tx: Prisma.TransactionClient, guildId: string): Promise<bigint> {
  return (await tx.monitoringSafeLog.aggregate({ where: { guildId }, _max: { id: true } }))._max.id ?? 0n;
}

/** A appeler une fois au demarrage du bot. */
export function demarrerEnvoiCoffres(): void {
  void envoyerCoffres();
  setInterval(() => void envoyerCoffres(), PASSE_MS).unref();
}
