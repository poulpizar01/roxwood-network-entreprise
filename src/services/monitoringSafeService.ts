import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import type { MouvementCoffre, MouvementLu } from "./coffreMouvement.js";

/**
 * Journal des logs de coffre (`MonitoringSafeLog`) et registre des mouvements (`MonitoringSafe`,
 * `MonitoringSafeMovement`). Tout s'ecrit dans UNE transaction : un log est pris en compte en entier, une seule
 * fois, ou pas du tout. L'envoi aux sites lit ce journal (coffreEnvoi.ts).
 */

/** Un log a enregistrer. `champs` : champs bruts du cadre, transmis tels quels (des sites les lisent). */
export type LogCoffreRecu = {
  guildId: string;
  salonId: string;
  messageId: string;
  embedIndex: number;
  lu: MouvementLu;
  champs: Record<string, string>;
  description: string;
  date: string;
  dateSource: "log" | "message";
};

/**
 * Coffre d'un mouvement, cree s'il est nouveau. D'entreprise : le numero fait foi ; un coffre connu par sa seule
 * position (logs d'avant) recoit son numero et garde ses mouvements. null : rien ne l'identifie.
 */
async function trouverCoffre(tx: Prisma.TransactionClient, guildId: string, salonId: string, coffre: NonNullable<MouvementLu["coffre"]>) {
  const table = tx.monitoringSafe;
  if (coffre.type === "supplementaire") return table.upsert({ where: { salonId }, create: { guildId, salonId }, update: {} });

  const { numero, position } = coffre;
  const parPosition = position ? await table.findUnique({ where: { guildId_positionKey: { guildId, positionKey: position } } }) : null;
  if (!numero) return parPosition ?? (position ? table.create({ data: { guildId, positionKey: position } }) : null);

  const parNumero = await table.findUnique({ where: { guildId_numero: { guildId, numero } } });
  if (!parNumero && parPosition && !parPosition.numero) return table.update({ where: { id: parPosition.id }, data: { numero } });
  if (parNumero && (!position || parNumero.positionKey === position)) return parNumero;

  // la position passe a ce numero : un autre numero la libere, un ancien coffre sans numero est repris avec ses mouvements
  if (parPosition?.numero) await table.update({ where: { id: parPosition.id }, data: { positionKey: null } });
  else if (parPosition && parNumero) {
    await tx.monitoringSafeMovement.updateMany({ where: { safeId: parPosition.id }, data: { safeId: parNumero.id } });
    await table.delete({ where: { id: parPosition.id } });
  }
  return parNumero
    ? table.update({ where: { id: parNumero.id }, data: { positionKey: position } })
    : table.create({ data: { guildId, numero, positionKey: position } });
}

/** Enregistre un log. Renvoie son contenu a envoyer, ou null s'il l'etait deja (message relu, evenement recu deux fois). */
export async function enregistrerLogCoffre(log: LogCoffreRecu): Promise<Record<string, unknown> | null> {
  const { guildId, salonId, messageId, embedIndex, lu, champs, description } = log;
  return prisma.$transaction(async (tx) => {
    // Un log a la fois par serveur : les rangs du journal se suivent dans l'ordre d'ecriture, l'envoi n'en saute aucun.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`coffres:${guildId}`}, 0))`;
    if (await tx.monitoringSafeLog.findUnique({ where: { messageId_embedIndex: { messageId, embedIndex } }, select: { id: true } })) return null;

    const coffre = lu.coffre && (await trouverCoffre(tx, guildId, salonId, lu.coffre));
    const suite = coffre ? (await tx.monitoringSafe.update({ where: { id: coffre.id }, data: { suite: { increment: 1 } } })).suite : null;

    const { objet, sens, quantite, auteur } = lu;
    let parsed: Record<string, unknown> | null = null; // forme historique, encore lue par des sites
    if (objet && quantite) {
      parsed = { direction: sens === "entree" ? "in" : "out", quantity: quantite, itemLabel: objet.nom };
      if (coffre && objet.cle) {
        await tx.monitoringSafeMovement.create({
          data: { safeId: coffre.id, itemId: objet.cle, quantity: sens === "entree" ? quantite : -quantite, playerDiscordId: auteur.discordId, playerName: champs.playerName },
        });
        const stock = await tx.monitoringSafeMovement.aggregate({ where: { safeId: coffre.id, itemId: objet.cle }, _sum: { quantity: true } });
        parsed.stockAfter = stock._sum.quantity ?? 0;
      }
    }

    const mouvement: MouvementCoffre = { version: 1, ...lu, salonId, date: log.date, dateSource: log.dateSource, messageId, embedIndex, suite };
    const payload = { ...champs, description, messageId, embedIndex, parsed, mouvement };
    await tx.monitoringSafeLog.create({ data: { guildId, salonId, messageId, embedIndex, etat: lu.etat, payload: payload as Prisma.InputJsonObject } });
    return payload;
  }, { maxWait: 15_000, timeout: 30_000 });
}
