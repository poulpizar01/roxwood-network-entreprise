import type { CatalogItem, CatalogItemField, OrderStatus, PaymentStatus } from "@prisma/client";
import { escapeMarkdown } from "discord.js";
import { prisma } from "../db/prisma.js";

/**
 * Service de gestion de la commande (`ServiceOrder`, 1:1 avec un `Ticket` de type SERVICE)
 * et de ses lignes (`OrderItem`). Composition initiale cote client (self-service : select
 * menu + modal), pilotage ensuite via les boutons du message "Commande validee" (statut,
 * paiement, facture, corrections) — voir `orderLogService.ts` et `interactionCreate.ts`.
 */

/**
 * Recupere la commande d'un ticket, ou la cree si elle n'existe pas encore (statut
 * PENDING/UNPAID par defaut). Appele des l'ouverture d'un ticket SERVICE, avant meme
 * que le client n'ait ajoute le moindre article.
 */
export async function getOrCreateOrder(ticketId: string) {
  const existing = await prisma.serviceOrder.findUnique({ where: { ticketId } });
  if (existing) return existing;

  // guildId copie du ticket : sert a l'unicite du numero de facture par guilde.
  const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId }, select: { guildId: true } });
  return prisma.serviceOrder.create({ data: { ticketId, guildId: ticket.guildId } });
}

/** Quantite maximale par ligne (evite un depassement d'entier en base et un total absurde). */
export const MAX_QUANTITY = 10000;

/**
 * Lit la quantite saisie : espaces retires, chiffres uniquement, entre 1 et `MAX_QUANTITY`.
 * Vide (champ facultatif laisse vide) = 1 ; toute autre saisie invalide (« 2,5 », « trois »,
 * « 1.000 ») renvoie `null` plutot que d'etre convertie en silence.
 */
export function parseQuantity(raw: string): number | null {
  const cleaned = raw.replace(/\s/g, "");
  if (cleaned === "") return 1;
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return n >= 1 && n <= MAX_QUANTITY ? n : null;
}

/**
 * Ajoute une ligne de commande a partir des reponses du client au modal dynamique genere
 * pour un article de catalogue. Separe la reponse du champ QUANTITY (si present) des autres :
 * la premiere alimente `OrderItem.quantity` (utilise dans le calcul du prix), les secondes
 * sont stockees telles quelles comme `OrderItemAnswer` (affichees ensuite sur la facture).
 * `name`/`unitPrice` sont copies (snapshot) depuis le catalogue au moment de la commande,
 * pour que le prix facture reste correct meme si l'article catalogue change ensuite.
 *
 * @param orderId - commande a laquelle rattacher la ligne
 * @param catalogItem - article choisi par le client
 * @param answers - reponses du client, chacune associee au `CatalogItemField` correspondant
 */
export async function addItemFromAnswers(
  orderId: string,
  catalogItem: CatalogItem,
  answers: { field: CatalogItemField; value: string }[]
) {
  const quantityAnswer = answers.find((a) => a.field.style === "QUANTITY");
  const quantity = quantityAnswer ? parseQuantity(quantityAnswer.value) : 1;
  if (quantity === null) throw new Error("Quantité invalide.");
  const otherAnswers = answers.filter((a) => a.field.style !== "QUANTITY");

  return prisma.orderItem.create({
    data: {
      orderId,
      catalogItemId: catalogItem.id,
      name: catalogItem.name,
      unitPrice: catalogItem.price,
      weightGrams: catalogItem.weightGrams,
      quantity,
      answers: {
        create: otherAnswers.map((a) => ({ question: a.field.label, answer: a.value })),
      },
    },
    include: { answers: true },
  });
}

/**
 * Ajoute une ligne de commande manuellement (sans passer par le formulaire client), pour
 * le cas exceptionnel ou le staff doit corriger/completer une commande depuis `/order add-item`.
 * Ne cree aucune `OrderItemAnswer` (pas de reponses a des champs personnalises dans ce cas).
 */
export async function addItem(orderId: string, catalogItem: CatalogItem, quantity = 1) {
  return prisma.orderItem.create({
    data: {
      orderId,
      catalogItemId: catalogItem.id,
      name: catalogItem.name,
      unitPrice: catalogItem.price,
      weightGrams: catalogItem.weightGrams,
      quantity: Math.max(1, quantity),
    },
  });
}

/** Retire une ligne de commande (correction staff, bouton "Retirer un article"). */
export async function removeItem(orderId: string, orderItemId: string) {
  await prisma.orderItem.deleteMany({ where: { id: orderItemId, orderId } });
}

/**
 * Memorise l'id de l'unique message de commande dans le salon du ticket, pour pouvoir
 * l'editer en place a chaque changement plutot que d'en reposter un nouveau.
 */
export async function saveConfirmationMessageId(orderId: string, messageId: string) {
  return prisma.serviceOrder.update({ where: { id: orderId }, data: { confirmationMessageId: messageId } });
}

/**
 * Marque la commande comme validee par le client (clic sur "Valider la commande") — bascule
 * le message de commande de son style "composition" vers son style "suivi/facturation" pour
 * tout ajout ulterieur d'article (voir `orderLogService.upsertOrderMessage`). Renvoie `false`
 * si la commande etait deja validee.
 */
export async function markConfirmed(orderId: string): Promise<boolean> {
  // Garde atomique : seul le premier clic bascule la commande, un second renvoie false.
  const { count } = await prisma.serviceOrder.updateMany({ where: { id: orderId, confirmed: false }, data: { confirmed: true } });
  return count === 1;
}

/** Change le statut logistique de la commande (PENDING / PREPARING / DELIVERED / CANCELLED). */
export async function setStatus(orderId: string, status: OrderStatus) {
  return prisma.serviceOrder.update({ where: { id: orderId }, data: { status } });
}

/** Change le statut de paiement (UNPAID / PAID). Passer a PAID declenche la generation de facture (voir order.ts). */
export async function setPaymentStatus(orderId: string, paymentStatus: PaymentStatus) {
  return prisma.serviceOrder.update({ where: { id: orderId }, data: { paymentStatus } });
}

/** Passe la commande a PAID de facon atomique : renvoie `false` si elle l'etait deja (double clic). */
export async function markPaid(orderId: string): Promise<boolean> {
  const { count } = await prisma.serviceOrder.updateMany({ where: { id: orderId, paymentStatus: "UNPAID" }, data: { paymentStatus: "PAID" } });
  return count === 1;
}

/** Montant affiche (« 1 500 $ ») : meme format partout (messages, facture, menus). */
export function formatMoney(amount: number): string {
  return `${amount.toLocaleString("fr-FR")} $`;
}

/** Poids affiche en kg (« 0,5 kg », « 0,02 kg »), jusqu'a 3 decimales pour ne pas arrondir 20 g a 0. */
export function formatWeight(grams: number): string {
  return `${(grams / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 3 })} kg`;
}

/** Camions necessaires pour transporter le poids total (arrondi au camion superieur). */
export function trucksNeeded(totalWeightGrams: number, capacityGrams: number): number {
  return Math.ceil(totalWeightGrams / capacityGrams);
}

/** Definit les frais de livraison factures (montant absolu, ajoute au total). */
export async function setDeliveryFee(orderId: string, deliveryFee: number) {
  return prisma.serviceOrder.update({ where: { id: orderId }, data: { deliveryFee } });
}

/** Definit la reduction accordee, en pourcentage du sous-total (0-100). */
export async function setDiscountPercent(orderId: string, discountPercent: number) {
  return prisma.serviceOrder.update({ where: { id: orderId }, data: { discountPercent } });
}


/** Recupere la commande d'un ticket par son id de ticket, avec ses lignes et reponses. */
export async function getOrderByTicket(ticketId: string) {
  return prisma.serviceOrder.findUnique({
    where: { ticketId },
    include: { items: { include: { answers: true } } },
  });
}

/** Calcule le sous-total d'une commande (somme de `unitPrice * quantity` sur toutes les lignes, hors livraison/reduction). */
export function computeTotal(order: { items: { unitPrice: number; quantity: number }[] }): number {
  return order.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
}

/** Calcule le montant de la reduction (pourcentage du sous-total, arrondi). */
export function computeDiscountAmount(order: { items: { unitPrice: number; quantity: number }[]; discountPercent: number }): number {
  return Math.round((computeTotal(order) * order.discountPercent) / 100);
}

/** Calcule le total final d'une commande : sous-total + livraison - reduction (voir la facture). */
export function computeGrandTotal(order: {
  items: { unitPrice: number; quantity: number }[];
  deliveryFee: number;
  discountPercent: number;
}): number {
  return computeTotal(order) + order.deliveryFee - computeDiscountAmount(order);
}

/**
 * Calcule le poids total d'une commande (grammes), a partir des lignes qui ont un poids
 * configure — celles qui n'en ont pas sont ignorees plutot que de compter comme 0 kg. Retourne
 * `null` si aucune ligne n'a de poids configure (voir `buildInvoiceEmbed` : le champ "Poids
 * total" est alors omis entierement de la facture plutot que d'afficher "0kg" trompeur).
 */
export function computeTotalWeightGrams(order: { items: { weightGrams: number | null; quantity: number }[] }): number | null {
  const weighted = order.items.filter((item) => item.weightGrams !== null);
  if (weighted.length === 0) return null;
  return weighted.reduce((sum, item) => sum + item.weightGrams! * item.quantity, 0);
}

/** Nombre de lignes sans poids configure (le poids total est alors partiel). */
export function countUnweightedItems(order: { items: { weightGrams: number | null }[] }): number {
  return order.items.filter((item) => item.weightGrams === null).length;
}

/** Texte saisi par un membre, affiche dans un embed : markdown neutralise, liens masques `[texte](url)` compris (non couverts par `escapeMarkdown`). */
export function escapeMemberText(text: string): string {
  return escapeMarkdown(text).replace(/[[\]]/g, "\\$&");
}

/** Decoupe des lignes en blocs de `max` caracteres au plus (limite d'un champ d'embed), une ligne trop longue etant tronquee. */
export function chunkLines(lines: string[], max = 1024): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const raw of lines) {
    const line = raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
    if (current && current.length + 1 + line.length > max) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Ligne d'article affichee au staff : nom, quantite, montant, puis les reponses du client (`> Question : reponse`). */
export function formatItemLines(item: {
  name: string;
  quantity: number;
  unitPrice: number;
  answers: { question: string; answer: string }[];
}): string {
  const head = `**${item.name.slice(0, 200)}** x${item.quantity} — ${formatMoney(item.unitPrice * item.quantity)}`;
  const answers = item.answers.map((a) => `> ${a.question.slice(0, 100)} : ${escapeMemberText(a.answer.slice(0, 300))}`);
  return [head, ...answers].join("\n");
}

/**
 * Genere et persiste un numero de facture unique pour la commande : un compteur sequentiel
 * propre a la guilde (`GuildConfig.lastInvoiceNumber`), incremente atomiquement (l'increment
 * Prisma se traduit en `UPDATE ... SET x = x + 1` cote SQL, donc sans condition de course meme
 * si deux factures sont generees au meme instant). Purement numerique, sans prefixe ni lettre.
 * Increment et reservation se font dans une transaction : si la commande a deja un numero
 * (autre clic concurrent), l'increment est annule et le numero existant est renvoye
 * (`assigned: false`), sans consommer de numero.
 */
export async function setInvoiceNumber(guildId: string, orderId: string): Promise<{ invoiceNumber: string; assigned: boolean }> {
  const alreadyNumbered = new Error("already numbered");
  try {
    return await prisma.$transaction(async (tx) => {
      const config = await tx.guildConfig.update({
        where: { guildId },
        data: { lastInvoiceNumber: { increment: 1 } },
        select: { lastInvoiceNumber: true },
      });
      const invoiceNumber = String(config.lastInvoiceNumber);
      const { count } = await tx.serviceOrder.updateMany({ where: { id: orderId, invoiceNumber: null }, data: { invoiceNumber } });
      if (count === 0) throw alreadyNumbered; // annule l'increment
      return { invoiceNumber, assigned: true };
    });
  } catch (error) {
    if (error !== alreadyNumbered) throw error;
    const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: orderId }, select: { invoiceNumber: true } });
    return { invoiceNumber: order.invoiceNumber!, assigned: false };
  }
}
