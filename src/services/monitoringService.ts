import type { Message } from "discord.js";
import type { MonitoringLogType } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { getGuildConfig } from "./guildConfigService.js";
import { findLatestRecruitmentTicketByOpener } from "./ticketService.js";
import { getApplicationSummary, setStatus as setApplicationStatus } from "./recruitmentService.js";
import { applyRecruitmentAcceptance, refreshRecruitmentLogMessage } from "./recruitmentLogService.js";
import { enregistrerLogCoffre } from "./monitoringSafeService.js";
import { envoyerCoffres } from "./coffreEnvoi.js";
import { dispatchWebhook, type WebhookEventType } from "./webhookDispatcher.js";
import { TYPES_SUIVIS, filesSalons, suivreMessage } from "./monitoringCursorService.js";
import type { Issue } from "./monitoringCursorCore.js";
import {
  parseInvoice,
  parseRecruitment,
  parseSale,
  parseShift,
  estMessageWebhook,
  type RecruitmentParseResult,
  type ShiftParseResult,
} from "./monitoringParsers.js";
import { lireLogCoffre } from "./coffreLecture.js";
import { logger } from "../utils/logger.js";

/**
 * Ingestion des logs webhook FiveM (voir `MonitoringChannelConfig`) : detecte si un message
 * arrive dans un salon de monitoring configure, parse son embed, applique les effets de bord
 * specifiques au type (role "en service", finalisation de candidature, ledger de coffre), et
 * relaie toujours l'evenement brut (stockage + webhook sortant) meme quand le parsing du
 * texte libre echoue — voir le detail des motifs geres dans `monitoringParsers.ts`.
 */

export const WEBHOOK_EVENT_BY_TYPE: Record<MonitoringLogType, WebhookEventType> = {
  SHIFT: "monitoring.duty",
  RECRUITMENT: "monitoring.recruitment",
  SAFE: "monitoring.storage",
  INVOICE: "monitoring.invoice",
  SALE: "monitoring.sale",
};

type Cible = { config: NonNullable<Awaited<ReturnType<typeof getGuildConfig>>>; type: MonitoringLogType; supplementaire: boolean };

/** Config du serveur et salon de monitoring d'un message ; null s'il n'est pas dans un salon surveille. */
async function trouverCible(message: Message<true>): Promise<Cible | null> {
  const config = await getGuildConfig(message.guildId);
  if (!config) return null;
  // coffre supplementaire : ses logs n'ont pas de jobId, il se lit meme sans entreprise definie
  if (config.extraSafeChannels.some((c) => c.channelId === message.channelId)) return { config, type: "SAFE", supplementaire: true };
  if (!config.monitoringJobId) return null;
  const channelConfig = config.monitoringChannels.find((c) => c.channelId === message.channelId);
  return channelConfig ? { config, type: channelConfig.type, supplementaire: false } : null;
}

/**
 * Point d'entree appele par `messageCreate.ts` avant toute logique de ticket (un salon de
 * monitoring n'est jamais un salon de ticket). Retourne `true` si le message a ete reconnu
 * comme un log de monitoring (que le parsing/les effets de bord aient reussi ou non) — dans
 * ce cas l'appelant doit s'arreter la, `false` sinon (laisser le traitement normal continuer).
 *
 * Salons de ventes, de factures et de coffres : le message passe par la file du salon et fait avancer le curseur de
 * rattrapage (monitoringCursorService.ts) seulement une fois le site passe par l'acquittement.
 *
 * Toute la fonction est enveloppee dans un try/catch : `messageCreate` est un listener
 * d'evenement discord.js, et une exception non rattrapee ici tuerait tout le process (voir
 * le correctif `captureRejections` dans `index.ts`) — mieux vaut logger et ignorer ce log
 * precis que de faire planter le bot pour toutes les guildes.
 */
export async function ingestMonitoringMessage(message: Message<true>): Promise<boolean> {
  try {
    const cible = await trouverCible(message);
    if (!cible) return false;

    if (message.embeds.length === 0 && (cible.type !== "SAFE" || !estMessageWebhook(message))) return false;
    if (!estMessageWebhook(message)) {
      logger.warn(`Log de monitoring ignore : message ${message.id} non posté par un webhook (salon ${message.channelId})`);
      return false;
    }

    if (TYPES_SUIVIS.has(cible.type)) {
      await suivreMessage(message.guildId, message.channelId, message.id, () => traiterEmbeds(message, cible, false));
    } else {
      // Meme file par salon pour tous les types : fin/prise de service et mouvements de coffre gardent leur ordre.
      await filesSalons.enfiler(message.channelId, () => traiterEmbeds(message, cible, false));
    }
    return true;
  } catch (error) {
    logger.error(`Erreur lors de l'ingestion d'un log de monitoring dans ${message.channelId}`, error);
    return true;
  }
}

/**
 * Meme traitement pour un message RELU au rattrapage (monitoringReplayService.ts) : renvoie son sort au lieu de
 * l'avaler, pour que le curseur sache s'il peut avancer. `rejeu` ecarte les embeds sans horodatage : sans lui le
 * site ne peut pas reconnaitre un log deja recu, et le rejouer le doublerait.
 */
export async function traiterMessageSuivi(message: Message<true>, rejeu: boolean): Promise<Issue> {
  const cible = await trouverCible(message);
  if (!cible) return "echec"; // configuration retiree pendant le rattrapage : on ne sait pas, le curseur ne bouge pas
  if (!estMessageWebhook(message)) return "ignore";
  if (message.embeds.length === 0 && cible.type !== "SAFE") return "ignore";
  return traiterEmbeds(message, cible, rejeu);
}

/**
 * Traite tous les embeds d'un message. Sort : "ignore" si aucun n'est du bon metier, "echec" si un envoi n'a pas
 * ete acquitte par le site (une exception, elle, remonte a l'appelant), sinon "ok".
 */
async function traiterEmbeds(message: Message<true>, cible: Cible, rejeu: boolean): Promise<Issue> {
  const { config, type } = cible;
  if (type === "SAFE") return traiterCoffres(message, cible, rejeu);
  let envoye = false;
  let nonAcquitte = false;

  // Le webhook FiveM peut regrouper plusieurs evenements (ex: fin de service + prise de
  // service consecutives) dans un seul message Discord portant plusieurs embeds — il faut
  // donc tous les traiter, pas seulement le premier (`message.embeds[0]`), sous peine de
  // perdre silencieusement les evenements suivants et de desynchroniser les effets de bord
  // (ex: le role "en service" se retrouve retire par le dernier embed traite au lieu du
  // dernier evenement reellement survenu).
  for (const [embedIndex, embed] of message.embeds.entries()) {
    const description = embed.description ?? "";
    const fields = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));
    // Horodatage reel du log FiveM (affiche en bas de l'embed), distinct de l'heure d'envoi du webhook (sentAt,
    // webhookDispatcher.ts) : un recepteur qui ne garde que sentAt date ses evenements a l'heure d'envoi, en
    // retard de plusieurs minutes apres une panne reseau (le webhook est retente jusqu'a 30 min plus tard).
    if (embed.timestamp) fields.logTimestamp = embed.timestamp;

    if (fields.jobId !== config.monitoringJobId) continue;

    if (rejeu && !embed.timestamp) {
      logger.warn(`Rattrapage : embed sans horodatage ignore (message ${message.id}) — le site ne pourrait pas le dedoublonner`);
      continue;
    }

    const parsed = parseByType(type, description);
    if (!parsed) {
      logger.warn(`Log de monitoring ${type} non reconnu (guilde ${message.guildId}) : "${description}"`);
    }

    const conserver = () => prisma.monitoringEvent.create({
      data: {
        guildId: message.guildId,
        type,
        rawFields: { ...fields, description, parsed: parsed ?? null },
      },
    });
    if (!rejeu) await conserver();

    // Certains effets de bord calculent une donnee derivee utile au webhook sortant (ex: le
    // niveau de stock apres un mouvement de coffre) que le parsing seul ne peut pas connaitre
    // (il faut interroger la base) — fusionnee dans `parsed` plutot que d'exposer un objet
    // separe, le recepteur externe n'a qu'un seul endroit a regarder pour les donnees calculees.
    let sideEffectExtra: Record<string, unknown> | undefined;
    if (parsed) {
      sideEffectExtra = await applySideEffect(message, config, type, fields, parsed);
    }

    const acquitte = await dispatchWebhook(message.guildId, WEBHOOK_EVENT_BY_TYPE[type], {
      ...fields,
      description,
      // Identite stable du log (meme message, meme rang = memes valeurs au rejeu) : le site s'en sert pour distinguer deux logs identiques a la seconde.
      messageId: message.id,
      embedIndex,
      parsed: parsed ? { ...parsed, ...sideEffectExtra } : null,
    }, null, !rejeu);
    // relu toutes les 10 minutes tant que le site est en panne : conserve une fois accepte, pas a chaque essai
    if (rejeu && acquitte) await conserver();
    envoye = true;
    if (!acquitte) nonAcquitte = true;
  }

  return nonAcquitte ? "echec" : envoye ? "ok" : "ignore";
}

/** Postgres refuse ce caractere : un seul bloquerait la lecture du salon. */
const sansNul = (texte: string) => texte.replaceAll("\0", "");

/** Un log d'armurerie plus vieux n'est pas envoye au rattrapage : son site le daterait mal. */
const ARMURERIE_AGE_MAX_MS = 3 * 24 * 3600 * 1000;

/**
 * Logs de coffre : chaque cadre du message (ou son texte, s'il n'a pas de cadre) entre une seule fois au journal, puis
 * l'envoi aux sites se fait a part (coffreEnvoi.ts) : un site en panne ne retient jamais la lecture. Une exception
 * (base indisponible) remonte : le message n'est pas pris en compte.
 */
async function traiterCoffres(message: Message<true>, { config, supplementaire }: Cible, rejeu: boolean): Promise<Issue> {
  const salon = supplementaire ? "supplementaire" : "entreprise";
  const cadres = message.embeds.length > 0 ? message.embeds : [{ description: message.content, title: null, fields: [], timestamp: null }];
  let nouveau = false;

  for (const [embedIndex, cadre] of cadres.entries()) {
    const description = sansNul(cadre.description || cadre.title || "");
    const champs: Record<string, string> = Object.fromEntries(cadre.fields.map((f) => [sansNul(f.name), sansNul(f.value)]));
    if (cadre.timestamp) champs.logTimestamp = cadre.timestamp;
    const { jobId } = champs;
    if (!supplementaire && jobId !== undefined && jobId !== config.monitoringJobId) continue; // autre entreprise

    let lu = lireLogCoffre({ salon, texte: description, champs });
    if (!supplementaire && jobId === undefined) {
      if (lu.etat === "armurerie") continue;
      lu = { ...lu, etat: "inconnu", objet: null, sens: null, quantite: null }; // entreprise non prouvee : a montrer, pas a compter
    }
    if (lu.etat === "inconnu") logger.warn(`Log de coffre non reconnu (salon ${message.channelId}, message ${message.id}) : "${description}"`);

    const heureLog = cadre.timestamp ? new Date(cadre.timestamp) : null;
    const datee = heureLog !== null && !Number.isNaN(heureLog.getTime());
    const payload = await enregistrerLogCoffre({
      guildId: message.guildId, salonId: message.channelId, messageId: message.id, embedIndex, lu, champs, description,
      date: (datee ? heureLog : message.createdAt).toISOString(), dateSource: datee ? "log" : "message",
    });
    if (!payload) continue; // deja pris en compte
    nouveau = true;

    if (lu.etat === "armurerie") {
      if (rejeu && (!datee || Date.now() - message.createdTimestamp > ARMURERIE_AGE_MAX_MS)) {
        logger.warn(`Rattrapage : log d'armurerie sans heure ou trop ancien non envoye (message ${message.id})`);
        continue;
      }
      await dispatchWebhook(message.guildId, "monitoring.storage", payload);
    }
  }

  if (nouveau) void envoyerCoffres(message.guildId);
  return nouveau ? "ok" : "ignore";
}

function parseByType(type: Exclude<MonitoringLogType, "SAFE">, description: string) {
  switch (type) {
    case "SHIFT":
      return parseShift(description);
    case "RECRUITMENT":
      return parseRecruitment(description);
    case "INVOICE":
      return parseInvoice(description);
    case "SALE":
      return parseSale(description);
  }
}

async function applySideEffect(
  message: Message<true>,
  config: NonNullable<Awaited<ReturnType<typeof getGuildConfig>>>,
  type: MonitoringLogType,
  fields: Record<string, string>,
  parsed: NonNullable<ReturnType<typeof parseByType>>
): Promise<Record<string, unknown> | undefined> {
  // `type` (deduit du salon, voir `ingestMonitoringMessage`) et `parsed` (issu de
  // `parseByType(type, ...)`) sont deux parametres distincts du point de vue de TypeScript,
  // qui ne peut pas prouver leur correlation — on force le type ici plutot que de compter sur
  // un narrowing structurel par `in`, la correlation etant garantie par construction (meme
  // `type` utilise dans `parseByType` juste avant l'appel).
  if (type === "SHIFT") {
    const shift = parsed as ShiftParseResult;
    if (!config.onDutyRoleId || !fields.playerDiscord) return;
    try {
      const member = await message.guild.members.fetch(fields.playerDiscord);
      if (shift.direction === "in") await member.roles.add(config.onDutyRoleId);
      else await member.roles.remove(config.onDutyRoleId);
      logger.info(
        `Role "en service" ${shift.direction === "in" ? "ajoute a" : "retire de"} ${fields.playerDiscord} (guilde ${message.guildId})`
      );
    } catch (error) {
      logger.warn(`Echec de bascule du role "en service" pour ${fields.playerDiscord}`, error);
    }
    return;
  }

  if (type === "RECRUITMENT") {
    const recruitment = parsed as RecruitmentParseResult;
    if (recruitment.action !== "hired" || !fields.targetPlayerDiscord) return;

    const ticket = await findLatestRecruitmentTicketByOpener(message.guildId, fields.targetPlayerDiscord);
    if (!ticket) return;

    const application = await getApplicationSummary(ticket.id);
    if (!application || application.status === "ACCEPTED") return;

    await setApplicationStatus(ticket.id, "ACCEPTED");
    await refreshRecruitmentLogMessage(message.client, ticket.id);
    await applyRecruitmentAcceptance(message.client, ticket.id);
    return;
  }

  return undefined;
}
