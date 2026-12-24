import { randomBytes } from "node:crypto";
import { prisma } from "../db/prisma.js";
import { positionDepart } from "./coffreEnvoi.js";
import type { WebhookEventType } from "./webhookDispatcher.js";

/**
 * Gestion des abonnements webhook sortants (`WebhookSubscription`) — `webhookDispatcher.ts`
 * les lit pour l'envoi ; ce service permet de les gerer depuis le panneau
 * (voir "Monitoring" -> "Ajouter/Retirer un webhook"), sans acces direct a la base.
 */

/**
 * Controle l'URL d'un NOUVEL abonnement (les abonnements existants ne sont pas touches) : https
 * obligatoire, ni localhost, ni adresse privee/bouclage/link-local (IPv4 ou IPv6 litterale),
 * ni nom d'hote sans point. Renvoie le message d'erreur a afficher, ou null si l'URL convient.
 * Pas de resolution DNS : un nom public pointant vers une IP interne n'est pas detecte.
 */
export function checkWebhookUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "URL invalide : saisissez une adresse complète commençant par https:// (ex : https://monsite.fr/webhook).";
  }
  if (url.protocol !== "https:") return "L'URL doit commencer par https:// (les envois en clair ne sont pas acceptés).";
  const host = url.hostname.toLowerCase();
  const refused = "Cette adresse n'est pas acceptée : elle désigne le réseau local ou interne. Saisissez l'adresse publique de votre site.";
  if (host.startsWith("[")) {
    const v6 = host.slice(1, -1);
    // ::, ::1, ::ffff:x (IPv4 mappee), fc00::/7, fe80::/10
    return v6 === "::" || v6 === "::1" || v6.startsWith("::ffff:") || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) ? refused : null;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const privateV4 = a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    return privateV4 ? refused : null;
  }
  if (!host.includes(".") || /\.(localhost|local|internal|lan)$/.test(host)) return refused;
  return null;
}

/**
 * Cree un nouvel abonnement avec un secret genere aleatoirement, retourne le secret en clair
 * (a n'afficher qu'une seule fois a l'utilisateur — il n'est plus jamais reaffiche ensuite).
 * `label` n'a de sens que pour les abonnements "custom" (voir le schema) : les evenements
 * integres du bot sont deja identifies sans ambiguite par leur `eventType`.
 */
export async function createSubscription(guildId: string, eventType: WebhookEventType, url: string, label?: string) {
  const secret = randomBytes(32).toString("hex");
  const subscription = await prisma.webhookSubscription.create({
    data: { guildId, eventType, url, secret, label, coffreCurseur: await positionDepart(prisma, guildId) },
  });
  return { subscription, secret };
}

/** Liste les abonnements d'une guilde. */
export async function listSubscriptions(guildId: string) {
  return prisma.webhookSubscription.findMany({ where: { guildId }, orderBy: { createdAt: "asc" } });
}

/** Liste uniquement les abonnements "custom" d'une guilde — utilise pour choisir la cible d'un envoi manuel. */
export async function listCustomSubscriptions(guildId: string) {
  return prisma.webhookSubscription.findMany({ where: { guildId, eventType: "custom" }, orderBy: { createdAt: "asc" } });
}

/** Supprime un abonnement. No-op si l'id n'existe pas ou n'appartient pas a cette guilde. */
export async function removeSubscription(guildId: string, id: string) {
  await prisma.webhookSubscription.deleteMany({ where: { id, guildId } });
}
