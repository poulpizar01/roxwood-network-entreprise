import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type AttachmentBuilder, type Client } from "discord.js";
import {
  chunkLines,
  computeDiscountAmount,
  countUnweightedItems,
  formatItemLines,
  formatMoney,
  formatWeight,
  trucksNeeded,
  computeGrandTotal,
  computeTotal,
  computeTotalWeightGrams,
  escapeMemberText,
  getOrderByTicket,
  saveConfirmationMessageId,
  setInvoiceNumber,
} from "./orderService.js";
import { getTicketById } from "./ticketService.js";
import { getGuildConfig, getShopBanner } from "./guildConfigService.js";
import { dispatchWebhook } from "./webhookDispatcher.js";
import { logger } from "../utils/logger.js";
import { resolveImageDisplay } from "../utils/imageAttachment.js";

/**
 * Construction et mise a jour de l'unique message de commande dans le salon du ticket :
 * un embed "en cours" pendant que le client compose sa commande, puis un embed "suivi"
 * (recap + boutons Statut/Marquer payee/Facture/Ajouter/Retirer) une fois validee. Le
 * meme message est edite en place tout du long (voir `upsertOrderMessage`) plutot que
 * reposte a chaque article ajoute. Regroupe ici pour etre reutilisable a la fois par les
 * boutons (`interactionCreate.ts`) sans dependre d'un type d'interaction precis (juste un `Client`).
 */

/** Statuts logistiques disponibles pour une commande (independants du statut de paiement). */
export const ORDER_STATUS_CHOICES = [
  { name: "En attente", value: "PENDING" },
  { name: "En préparation", value: "PREPARING" },
  { name: "Livrée", value: "DELIVERED" },
  { name: "Annulée", value: "CANCELLED" },
] as const;

/** Libelle affichable d'un statut de commande (fallback sur la valeur brute si inconnue). */
export function orderStatusLabel(status: string): string {
  return ORDER_STATUS_CHOICES.find((c) => c.value === status)?.name ?? status;
}

type OrderWithItems = NonNullable<Awaited<ReturnType<typeof getOrderByTicket>>>;

/** Description d'embed : lignes d'articles (avec reponses du client), bornee a 4096 caracteres. */
function itemsDescription(order: OrderWithItems): string {
  const text = order.items.map(formatItemLines).join("\n") || "Aucun article";
  return text.length > 4096 ? `${text.slice(0, 4095)}…` : text;
}

/** Embed affiche pendant que le client compose sa commande (avant "Valider la commande"). */
function buildOrderInProgressEmbed(order: OrderWithItems): EmbedBuilder {
  const total = computeTotal(order);
  return new EmbedBuilder()
    .setTitle("Commande en cours")
    .setColor(0x5865f2)
    .setDescription(itemsDescription(order))
    .addFields({ name: "Total", value: formatMoney(total) });
}

/** Boutons affiches pendant la composition : continuer d'ajouter, ou valider. */
function buildOrderInProgressRow(): ActionRowBuilder<ButtonBuilder> {
  const addMore = new ButtonBuilder().setCustomId("order:add-more").setLabel("Ajouter un article").setStyle(ButtonStyle.Secondary);
  const confirm = new ButtonBuilder().setCustomId("order:confirm").setLabel("Valider la commande").setStyle(ButtonStyle.Success);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(addMore, confirm);
}

/**
 * Construit l'embed recapitulatif d'une commande validee (articles, statut, paiement, total).
 * "Total" reflete deja livraison/reduction si l'un des deux est defini (voir `computeGrandTotal`) ;
 * le detail (sous-total, livraison, reduction) n'est affiche que si au moins un des deux est
 * non nul, pour ne pas alourdir l'embed dans le cas courant ou aucun des deux n'est utilise.
 */
function buildOrderEmbed(order: OrderWithItems): EmbedBuilder {
  const grandTotal = computeGrandTotal(order);

  const embed = new EmbedBuilder()
    .setTitle("Commande")
    .setColor(order.paymentStatus === "PAID" ? 0x57f287 : 0x5865f2)
    .setDescription(itemsDescription(order))
    .setFooter({ text: "Boutons réservés au staff" })
    .addFields(
      { name: "Statut", value: `**${orderStatusLabel(order.status)}**`, inline: true },
      { name: "Paiement", value: order.paymentStatus === "PAID" ? "**Payée** ✅" : "**Non payée**", inline: true },
      { name: "Total", value: formatMoney(grandTotal), inline: true }
    );

  if (order.deliveryFee !== 0 || order.discountPercent !== 0) {
    embed.addFields(
      { name: "Sous-total articles", value: formatMoney(computeTotal(order)), inline: true },
      { name: "Livraison", value: formatMoney(order.deliveryFee), inline: true },
      {
        name: "Réduction",
        value: `${order.discountPercent}% (-${formatMoney(computeDiscountAmount(order))})`,
        inline: true,
      }
    );
  }

  return embed;
}

/**
 * Boutons du message de commande validee. Ligne 1 : suivi (statut, paiement, facture).
 * Ligne 2 : corrections manuelles exceptionnelles ("Ajouter un article" reutilise le
 * meme bouton/flux que le client, "Retirer un article" ouvre un menu des lignes existantes).
 */
function buildOrderActionRows(ticketId: string, paid: boolean): ActionRowBuilder<ButtonBuilder>[] {
  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`order:status:${ticketId}`).setLabel("Statut").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`order:mark-paid:${ticketId}`).setLabel("Marquer payée").setStyle(ButtonStyle.Success).setDisabled(paid),
    new ButtonBuilder().setCustomId(`order:invoice:${ticketId}`).setLabel("Facture").setStyle(ButtonStyle.Secondary)
  );
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`order:staff-add:${ticketId}`).setLabel("Ajouter un article").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`order:remove-item:${ticketId}`).setLabel("Retirer un article").setStyle(ButtonStyle.Danger)
  );
  const row3 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`order:set-delivery:${ticketId}`).setLabel("Livraison").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`order:set-discount:${ticketId}`).setLabel("Réduction").setStyle(ButtonStyle.Secondary)
  );
  return [row1, row2, row3];
}

/**
 * Cree l'unique message de commande d'un ticket s'il n'existe pas encore, ou l'edite en
 * place sinon — evite de reposter un nouveau message a chaque article ajoute. Choisit
 * automatiquement le style "en cours" ou "valide" selon `order.confirmed`. Si le message
 * memorise n'est plus accessible (supprime manuellement), en reposte un nouveau et met a
 * jour la reference.
 */
export async function upsertOrderMessage(client: Client, ticketId: string): Promise<void> {
  const ticket = await getTicketById(ticketId);
  const order = await getOrderByTicket(ticketId);
  if (!ticket || !order) return;

  const payload = order.confirmed
    ? { embeds: [buildOrderEmbed(order)], components: buildOrderActionRows(ticketId, order.paymentStatus === "PAID") }
    : { embeds: [buildOrderInProgressEmbed(order)], components: [buildOrderInProgressRow()] };

  const channel = await client.channels.fetch(ticket.channelId);
  if (!channel?.isTextBased() || channel.isDMBased()) return;

  if (order.confirmationMessageId) {
    try {
      const message = await channel.messages.fetch(order.confirmationMessageId);
      await message.edit(payload);
      return;
    } catch (error) {
      logger.warn(`Message de commande ${order.confirmationMessageId} introuvable, nouveau message poste`, error);
    }
  }

  const message = await channel.send(payload);
  await saveConfirmationMessageId(order.id, message.id);
}

/**
 * Envoie l'etat complet et courant d'une commande sur l'unique evenement `order.updated` —
 * meme raisonnement que `absenceService.dispatchAbsenceUpdated` : un recepteur qui veut
 * generer sa propre facture n'a qu'un type d'evenement a ecouter pour toujours avoir la
 * derniere version (articles, montants, statut de paiement), plutot que de recomposer l'etat
 * a partir de plusieurs evenements. Appelee a la validation de la commande par le client et a
 * chaque (re)generation de facture (voir `sendInvoiceForOrder`).
 */
export async function dispatchOrderUpdated(
  guildId: string,
  ticket: { id: string; channelId: string; openerId: string | null },
  order: OrderWithItems
): Promise<void> {
  // Sans attente : un site lent ne doit pas faire echouer l'interaction (et relancer la commande) ; echec seulement journalise.
  dispatchWebhook(guildId, "order.updated", {
    orderId: order.id,
    ticketId: ticket.id,
    channelId: ticket.channelId,
    customerId: ticket.openerId,
    confirmed: order.confirmed,
    status: order.status,
    paymentStatus: order.paymentStatus,
    invoiceNumber: order.invoiceNumber,
    items: order.items.map((i) => ({
      name: i.name,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      weightGrams: i.weightGrams,
      answers: i.answers.map((a) => ({ question: a.question, answer: a.answer })),
    })),
    subtotal: computeTotal(order),
    deliveryFee: order.deliveryFee,
    discountPercent: order.discountPercent,
    discountAmount: computeDiscountAmount(order),
    total: computeGrandTotal(order),
  }, order.id).catch((error) => logger.error(`Echec d'envoi du webhook order.updated pour la commande ${order.id}`, error));
}

/**
 * Construit l'embed de facture : articles, sous-total/livraison/reduction/total, et le
 * "profil boutique" configure par la guilde (RIB, telephone, message de remerciement,
 * banniere — voir `panel:service:set-shop-profile`). Poids total/camions requis ne sont
 * affiches que si au moins un article de la commande a un poids configure (voir
 * `computeTotalWeightGrams`) — sinon ces deux champs sont omis plutot que d'afficher "0kg".
 */
async function buildInvoiceEmbed(
  guildId: string,
  guildName: string,
  customerLabel: string,
  order: OrderWithItems,
  invoiceNumber: string
): Promise<{ embed: EmbedBuilder; files: AttachmentBuilder[] }> {
  const config = await getGuildConfig(guildId);
  const subtotal = computeTotal(order);
  const grandTotal = computeGrandTotal(order);
  const discountAmount = computeDiscountAmount(order);
  const totalWeightGrams = computeTotalWeightGrams(order);

  const embed = new EmbedBuilder()
    .setTitle(guildName.slice(0, 256))
    .setColor(order.paymentStatus === "PAID" ? 0x57f287 : 0x5865f2)
    .setDescription(`**Facture n° ${invoiceNumber}**`)
    .addFields(
      { name: "Entreprise", value: guildName.slice(0, 1024), inline: true },
      { name: "Commande passée par", value: escapeMemberText(customerLabel).slice(0, 1024), inline: true },
      { name: "Date", value: order.createdAt.toLocaleDateString("fr-FR"), inline: true }
    );

  // Un champ d'embed est limite a 1024 caracteres : les articles sont repartis sur plusieurs champs.
  const itemChunks = chunkLines(order.items.map(formatItemLines));
  (itemChunks.length > 0 ? itemChunks : ["Aucun article"]).forEach((value, index) =>
    embed.addFields({ name: index === 0 ? "Articles de la commande" : "Articles (suite)", value })
  );
  embed.addFields(
    { name: "Sous-total", value: formatMoney(subtotal), inline: true },
    { name: "Livraison facturée", value: formatMoney(order.deliveryFee), inline: true },
    { name: "Réduction appliquée", value: `${order.discountPercent}% (-${formatMoney(discountAmount)})`, inline: true },
    { name: "TOTAL À PAYER", value: `**${formatMoney(grandTotal)}**` }
  );

  if (totalWeightGrams !== null) {
    const unweighted = countUnweightedItems(order);
    const partial = unweighted > 0 ? ` (partiel : ${unweighted} article(s) sans poids)` : "";
    embed.addFields({ name: "Poids total", value: `${formatWeight(totalWeightGrams)}${partial}`, inline: true });
    if (config?.truckCapacityGrams) {
      embed.addFields({ name: "Camions requis", value: String(trucksNeeded(totalWeightGrams, config.truckCapacityGrams)), inline: true });
    }
  }

  // Valeurs deja en base potentiellement plus longues que les limites actuelles des modals : tronquees a l'affichage.
  if (config?.shopRib) embed.addFields({ name: "RIB pour le règlement", value: config.shopRib.slice(0, 1024) });

  const footerLines = [config?.shopThankYouMessage, config?.shopPhone ? `Téléphone : ${config.shopPhone}` : null].filter(
    (line): line is string => Boolean(line)
  );
  if (footerLines.length > 0) embed.setFooter({ text: footerLines.join("\n").slice(0, 2048) });

  const files: AttachmentBuilder[] = [];
  const banner = await getShopBanner(guildId);
  const image = banner ? await resolveImageDisplay(banner, `shop-banners/${guildId}`) : null;
  if (image) {
    embed.setImage(image.url);
    if (image.attachment) files.push(image.attachment);
  }

  return { embed, files };
}

/**
 * Construit et poste l'embed de facture dans le salon du ticket. Reutilise le numero de
 * facture existant s'il y en a deja un, pour eviter que renvoyer la facture n'en change
 * le numero. Resout le pseudo affiche du client (fallback "Client" si le membre a quitte
 * le serveur ou si l'opener n'a pas pu etre determine a l'ouverture du ticket).
 */
export async function sendInvoiceForOrder(
  client: Client,
  guildId: string,
  ticket: { id: string; channelId: string; openerId: string | null },
  order: OrderWithItems
): Promise<void> {
  const invoiceNumber = order.invoiceNumber ?? (await setInvoiceNumber(guildId, order.id)).invoiceNumber;

  let guildName = "Entreprise"; // repli neutre si la guilde Discord est introuvable
  let customerLabel = "Client";
  try {
    const guild = await client.guilds.fetch(guildId);
    guildName = guild.name;
    if (ticket.openerId) {
      try {
        const member = await guild.members.fetch({ user: ticket.openerId, force: true });
        customerLabel = member.displayName;
      } catch {
        // membre introuvable (parti du serveur) : on garde le libelle par defaut
      }
    }
  } catch (error) {
    logger.warn(`Impossible de recuperer la guilde ${guildId} pour la facture`, error);
  }

  const { embed, files } = await buildInvoiceEmbed(guildId, guildName, customerLabel, order, invoiceNumber);

  const channel = await client.channels.fetch(ticket.channelId);
  if (channel?.isTextBased() && !channel.isDMBased()) {
    await channel.send({ embeds: [embed], files });
  }

  // `order.invoiceNumber` peut encore etre `null` en memoire si c'est cet appel qui vient de
  // le generer (setInvoiceNumber ecrit en base mais ne mute pas l'objet local) : on passe le
  // numero resolu explicitement plutot que de relire un champ potentiellement perime.
  await dispatchOrderUpdated(guildId, ticket, { ...order, invoiceNumber });
}
