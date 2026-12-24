/**
 * Format commun d'un mouvement de coffre entre le bot et les sites : cle `mouvement` du payload de
 * `monitoring.storage`. Decrit aussi dans docs/webhooks.md du modele de site ; les vrais logs et leur traduction
 * attendue sont dans test/donnees/logs-coffres.json, fichier identique dans les deux depots.
 *
 * Tout est regroupe sous UNE cle parce que le payload recopie les champs bruts de l'embed : un champ ajoute par le
 * jeu ne peut pas ecraser le notre. Ces champs bruts restent en place, des sites les lisent deja (armurerie).
 */

/**
 * - `reconnu` : depot ou retrait compris ; objet, sens et quantite sont remplis.
 * - `inconnu` : log d'un salon de coffre que le bot ne comprend pas. Transmis quand meme : rien n'est ecarte en silence.
 * - `armurerie` : autre script du jeu, qui passe par le meme salon. Ce n'est pas un coffre, le stock l'ignore.
 */
export type EtatMouvement = "reconnu" | "inconnu" | "armurerie";

/**
 * Coffre d'entreprise : identifie par `numero` (fin du log), `position` (`targetPosition`) en secours et en controle.
 * Coffre supplementaire : identifie par son salon Discord. Le nom ecrit dans un log est libre, il n'identifie rien.
 */
export type CoffreLu =
  | { type: "entreprise"; numero: string | null; position: string | null }
  | { type: "supplementaire" };

/** Ce qui se lit dans le log seul (meme log = meme resultat). */
export type MouvementLu = {
  etat: EtatMouvement;
  /** null : armurerie. */
  coffre: CoffreLu | null;
  /** `cle` (itemId) absente des coffres supplementaires ; `serie` : numero de serie d'une arme, retire du nom. */
  objet: { nom: string; cle: string | null; serie: string | null } | null;
  sens: "entree" | "sortie" | null;
  /** Entier, 1 au moins. */
  quantite: number | null;
  /** Coffre supplementaire : nom du personnage seulement. */
  auteur: { discordId: string | null; personnage: string | null };
};

/** Ce que le bot envoie. */
export type MouvementCoffre = MouvementLu & {
  version: 1;
  salonId: string;
  /** Heure du log, sinon heure d'envoi du message Discord ; ISO, et la meme a chaque renvoi. */
  date: string;
  dateSource: "log" | "message";
  /** Identite du log : deux messages differents sont deux mouvements, meme identiques. */
  messageId: string;
  embedIndex: number;
  /** Compteur par coffre (+1 par log, `inconnu` compris) : un trou signale un mouvement non recu. null : coffre non identifie. */
  suite: number | null;
};
