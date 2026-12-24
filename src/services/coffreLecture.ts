import type { CoffreLu, MouvementLu } from "./coffreMouvement.js";
import { MONTANT, montant } from "./monitoringParsers.js";

/** Un log de coffre tel que recu : cadre Discord (description + champs) ou message ordinaire (texte sur plusieurs lignes). */
export type LogCoffre = { salon: "entreprise" | "supplementaire"; texte: string; champs?: Record<string, string | undefined> };

// le jeu ecrit « dépot » ; accents, casse et apostrophe varient d'un script a l'autre
const ENTREPRISE = new RegExp(String.raw`^(?:(a retir[ée])|d[ée]p[oô]t de) ${MONTANT}x (.+) (?:du|dans le) coffre de l['’]entreprise(?: \(.*\))?$`, "i");
const SUPPLEMENTAIRE = new RegExp(String.raw`^(.+?) a (?:(retir[ée])|d[ée]pos[ée]) ${MONTANT}x (.+)$`, "i");
const NUMERO = /\((\d+)\)$/;
const SERIE = / \(([A-Z0-9]{10})\)$/;
/** « 7x A, 3x B » : plusieurs objets dans un log, format jamais vu. Mieux vaut un log inconnu qu'un objet mal nomme. */
const PLUSIEURS = /[,;+] ?\d+ ?x /i;
/** Phrases du script d'armurerie : meme salon, meme webhook, mais pas un coffre. */
const ARMURERIE = /^(?:r[ée]cup(?:[ée]r|ar)ation d(?:['’]un\(e\)|e \d+x) .+|d[ée]p[oô]t de l['’][ée]quipement)$/i;
const QUANTITE_MAX = 2_147_483_647; // colonne entiere des sites

/** Mise en forme Discord retiree, espaces (insecables compris) reduits, accents composes. */
const nettoyer = (texte: string) => texte.normalize("NFC").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
const valeur = (champ: string | undefined) => (champ && nettoyer(champ)) || null;

/** Traduit un log de coffre (format : coffreMouvement.ts). Ne leve jamais : ce qui n'est pas compris ressort `inconnu`. */
export function lireLogCoffre({ salon, texte, champs = {} }: LogCoffre): MouvementLu {
  const lignes = texte.split("\n").map(nettoyer).filter(Boolean);
  const discordId = champs.playerDiscord?.trim() ?? "";
  const auteur = { discordId: /^\d{15,22}$/.test(discordId) ? discordId : null, personnage: valeur(champs.playerCharacter) ?? valeur(champs.playerName) };
  const vide = { objet: null, sens: null, quantite: null, auteur };

  if (salon === "entreprise" && lignes.some((l) => ARMURERIE.test(l))) return { etat: "armurerie", coffre: null, ...vide };

  const motif = salon === "entreprise" ? ENTREPRISE : SUPPLEMENTAIRE;
  const lus = lignes.filter((l) => motif.test(l));
  const ligne = lus[0] ?? lignes.at(-1) ?? "";
  // une seule parenthese, egale au nom de l'entreprise : c'est ce nom, pas un numero
  const numero = NUMERO.exec(ligne)?.[1] ?? null;
  const coffre: CoffreLu = salon === "supplementaire" ? { type: "supplementaire" } : {
    type: "entreprise",
    numero: numero && numero === champs.jobName?.trim() && !/\) \(\d+\)$/.test(ligne) ? null : numero,
    position: valeur(champs.targetPosition),
  };
  const inconnu: MouvementLu = { etat: "inconnu", coffre, ...vide };
  if (lus.length !== 1) return inconnu;

  const m = motif.exec(ligne)!;
  const [personnage, retrait, nombre, brut] = salon === "entreprise" ? [auteur.personnage, m[1], m[2], m[3]] : [m[1], m[2], m[3], m[4]];
  const quantite = montant(nombre);
  if (quantite < 1 || quantite > QUANTITE_MAX || PLUSIEURS.test(brut)) return inconnu;

  const serie = SERIE.exec(brut)?.[1] ?? null;
  return {
    etat: "reconnu", coffre, quantite, sens: retrait ? "sortie" : "entree",
    objet: { nom: serie ? brut.replace(SERIE, "") : brut, cle: valeur(champs.itemId), serie: serie ?? valeur(champs.itemUniqueId) },
    auteur: { discordId: auteur.discordId, personnage },
  };
}

export type SafeParseResult = { direction: "in" | "out"; quantity: number; itemLabel: string };

/** Forme historique (`parsed` du webhook sortant et registre du bot), tiree de la meme lecture. */
export function parseSafe(description: string, salon: LogCoffre["salon"] = "entreprise"): SafeParseResult | null {
  const { objet, sens, quantite } = lireLogCoffre({ salon, texte: description });
  return objet && quantite ? { direction: sens === "entree" ? "in" : "out", quantity: quantite, itemLabel: objet.nom } : null;
}
