import type { Guild } from "discord.js";
import { markGuildReturned } from "../services/guildPurgeService.js";
import { logger } from "../utils/logger.js";

/** Le bot rejoint une guilde (ou la retrouve apres une panne) : annule une purge en attente. */
export async function onGuildCreate(guild: Guild): Promise<void> {
  try {
    await markGuildReturned(guild.id);
  } catch (error) {
    logger.error(`Echec de l'annulation de la purge de la guilde ${guild.id}`, error);
  }
}
