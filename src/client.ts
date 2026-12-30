import { Client, GatewayIntentBits, Partials } from "discord.js";

/**
 * Instance unique du client discord.js, configuree avec les intents/partials necessaires :
 * - `Guilds` : evenements de base (canaux, guildes) et enregistrement des commandes.
 * - `GuildMessages` + `MessageContent` : lire le contenu des messages (logs de monitoring, detection de la 1ere reponse du staff).
 * - `GuildMessageReactions` : reagir a la reaction "poubelle" sur les messages dedies du panneau
 *   (suppression manuelle, voir `messageReactionAdd.ts`).
 * Pas de `GuildMembers` (intent privilegie, refuse par Discord car non justifie) : roles et pseudos arrivent avec
 * chaque interaction ou message, ou se lisent un membre a la fois par l'API (`members.fetch`, sans intent). Le cache
 * des membres n'est donc plus tenu a jour : lire des roles ou un pseudo hors interaction exige `force: true`.
 * Les `partials` Channel/Message/Reaction permettent de recevoir des evenements sur des objets non
 * entierement mis en cache (ex: message ou reaction plus vieux que le cache, notamment apres un
 * redemarrage) sans que discord.js les ignore silencieusement.
 * `sweepers.messages` : sans balayage, discord.js garde par defaut jusqu'a 200 messages par
 * salon en cache indefiniment — sur un serveur avec beaucoup de salons actifs, ca ne redescend
 * jamais. Les messages retires du cache restent recuperables via `Partials.Message` si un
 * evenement les reference encore (ex: reaction 🗑️ tardive sur un message de panneau).
 */
export const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.Reaction],
  sweepers: {
    messages: {
      interval: 3600, // toutes les heures
      lifetime: 1800, // retire les messages en cache depuis plus de 30 minutes
    },
  },
});
