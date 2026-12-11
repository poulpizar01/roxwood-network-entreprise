import type { Command } from "./types.js";
import { configCommand } from "./config.js";
import { statsCommand } from "./stats.js";
import { absenceCommand } from "./absence.js";

/**
 * Registre central de toutes les commandes slash du bot. `onReady` s'en sert pour les
 * enregistrer aupres de l'API Discord (`commands`), et `onInteractionCreate` pour retrouver
 * le handler a executer a partir du nom de la commande invoquee (`commandsByName`).
 *
 * Le catalogue et l'etat des recrutements sont geres par le panneau d'administration par
 * boutons (voir `panelService.ts`, prefixe "panel:" dans interactionCreate.ts), pas par des
 * commandes slash. Il n'y a volontairement aucune commande de stock : elle serait accessible
 * a tout membre et exposerait le stock d'entreprise (donnee sensible).
 */
export const commands: Command[] = [configCommand, statsCommand, absenceCommand];

/** Index des commandes par nom (`data.name`), pour une resolution O(1) a chaque interaction. */
export const commandsByName = new Map(commands.map((c) => [c.data.name, c]));
