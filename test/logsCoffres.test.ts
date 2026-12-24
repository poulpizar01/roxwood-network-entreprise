import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { MouvementLu } from "../src/services/coffreMouvement.js";
import { lireLogCoffre } from "../src/services/coffreLecture.js";

type Log = { cas: string; origine: "reel" | "derive"; salon: "entreprise" | "supplementaire"; message: { texte?: string; description?: string; champs?: Record<string, string>; horodatage: string | null }; attendu: MouvementLu };
const { logs } = JSON.parse(readFileSync(new URL("./donnees/logs-coffres.json", import.meta.url), "utf8")) as { logs: Log[] };

// Le jeu d'essai sert de reference au bot et au site : une traduction qui ne vient pas du log fausserait les deux.
for (const { cas, salon, message, attendu: a } of logs) test(`log d'essai : ${cas}`, () => {
  const texte = message.description ?? message.texte ?? "", champs = message.champs ?? {};
  assert.deepEqual(lireLogCoffre({ salon, texte, champs }), a);
  assert.ok(texte && ["reconnu", "inconnu", "armurerie"].includes(a.etat));
  assert.equal(a.coffre?.type, a.etat === "armurerie" ? undefined : salon);
  if (a.coffre?.type === "entreprise") {
    assert.ok(a.coffre.numero || a.coffre.position, "coffre non identifiable");
    if (a.coffre.numero) assert.ok(texte.endsWith(`(${a.coffre.numero})`));
    assert.equal(a.coffre.position, champs.targetPosition);
  }
  if (a.etat !== "reconnu") return assert.deepEqual([a.objet, a.sens, a.quantite], [null, null, null]);
  assert.ok(a.objet && a.sens && Number.isInteger(a.quantite) && a.quantite! > 0);
  assert.ok(texte.includes(`${a.quantite}x ${a.objet.nom}${a.objet.serie ? ` (${a.objet.serie})` : ""}`));
  assert.equal(/d[ée]p[oô](t|sé)/.test(texte), a.sens === "entree");
  assert.equal(a.objet.cle, champs.itemId ?? null);
  assert.equal(a.auteur.discordId, champs.playerDiscord ?? null);
  assert.ok(a.auteur.personnage && (champs.playerCharacter ?? texte).includes(a.auteur.personnage));
});

test("log d'essai : chaque famille a un vrai dépôt et un vrai retrait", () => {
  for (const salon of ["entreprise", "supplementaire"]) for (const sens of ["entree", "sortie"])
    assert.ok(logs.some((l) => l.origine === "reel" && l.salon === salon && l.attendu.sens === sens), `${salon} ${sens}`);
});
