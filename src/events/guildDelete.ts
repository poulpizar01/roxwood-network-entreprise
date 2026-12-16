import type { Guild } from "discord.js";
import { markGuildLeft } from "../services/guildPurgeService.js";
import { logger } from "../utils/logger.js";

/** Le bot quitte une guilde (`available === false` = panne Discord, pas un depart : on ignore). */
export async function onGuildDelete(guild: Guild): Promise<void> {
  if (!guild.available) return;
  try {
    await markGuildLeft(guild.id);
  } catch (error) {
    logger.error(`Echec de l'enregistrement du départ de la guilde ${guild.id}`, error);
  }
}
